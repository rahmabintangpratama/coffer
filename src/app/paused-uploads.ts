import { type PausedUpload, useTransfers } from "@/features/transfers";
import { canWrite } from "@/features/readonly";
import { loadCopyGroups, t } from "@/lib/i18n";
import type { UploadRecord } from "@/lib/storage/db";
import { heldUploadIds, tryUploadLock } from "@/lib/storage/locks";
import type { ConnectionSummary } from "@/lib/types";
import { notifyToast } from "./toast";

/** A paused upload is kept this long, counted from when the upload started (AC-42.8, C-78). */
export const PAUSED_DAYS = 7;
/** A few short rounds, not a loop that never ends: for a lock that is still being released, or an abort the provider refused once. */
const ROUNDS = 4;
const GAP_MS = 1500;

export interface PausedOptions {
  /** Aborted when another connection opens or the app locks: nothing is added after that. */
  signal?: AbortSignal;
  /** Replaced by tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

type Fate = "paused" | "discard" | "old" | "expired";

/**
 * Whether `connection` may act on a stored upload (AC-42.13, D-57). It must reach the same endpoint and bucket. An upload
 * of a connection that is still saved belongs to that one alone. One of a connection that was never saved can only be
 * known by its place (AC-42.11), and must lie under this connection's start folder.
 */
export function belongsTo(record: UploadRecord, connection: ConnectionSummary, saved: ReadonlySet<string>): boolean {
  if (record.endpoint !== connection.endpoint || record.bucket !== (connection.bucket ?? "")) return false;
  return record.connectionId === connection.id || (!saved.has(record.connectionId) && record.key.startsWith(connection.prefix ?? ""));
}

const fateOf = (record: UploadRecord, connectionId: string, now: number): Fate => {
  // Left by a saved connection that has been removed: removing it meant ending its uploads (C-55).
  if (record.discard === true || (record.saved === true && record.connectionId !== connectionId)) return "discard";
  // Written before 0.2.0: it does not name its file, so it cannot be continued.
  if (record.file === undefined) return "old";
  return now - Date.parse(record.startedAt) > PAUSED_DAYS * 24 * 3600 * 1000 ? "expired" : "paused";
};

function rowOf(record: UploadRecord, connection: ConnectionSummary, name: string): PausedUpload {
  const total = Math.max(1, Math.ceil(record.size / record.partSize));
  const folder = record.key.slice(0, Math.max(0, record.key.lastIndexOf("/")));
  return { id: record.id, name, folder, partsDone: Math.min(record.parts.length, total), partsTotal: total, connection, record };
}

/**
 * The stored uploads of the open connection (FR-42, D-55), once its keys are there: after an unlock, or when a connection
 * to the same endpoint and bucket is made again (D-36). An upload that was cancelled or failed, one from before 0.2.0 and
 * one older than 7 days are aborted at the provider; the rest become paused rows of the transfer panel, which opens. A
 * record whose upload lock is held belongs to an upload that is running, here or in another tab, and is left alone; an
 * abort runs holding that lock. An abort that fails keeps its record for the next load.
 */
export async function loadPausedUploads(connection: ConnectionSummary, options: PausedOptions = {}): Promise<void> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const now = options.now ?? Date.now;
  const gone = () => options.signal?.aborted === true;
  useTransfers.getState().clearPaused();
  // A read-only key can neither continue nor abort an upload: the records wait for one that can.
  if (!canWrite(connection)) return;
  const [{ uploadStore }, { vault }] = await Promise.all([import("@/lib/storage/uploads"), import("@/lib/storage/vault")]);

  const candidates = async () => {
    const active = new Set(useTransfers.getState().transfers.map((transfer) => transfer.id));
    const [records, connections] = await Promise.all([uploadStore.list(), vault.saved()]);
    const saved = new Set(connections.map((entry) => entry.id));
    return records.filter((record) => belongsTo(record, connection, saved) && !active.has(record.id));
  };

  let pending = await candidates();
  if (pending.length === 0) return;
  const s3 = await import("@/lib/s3");
  const client = s3.clientFor(connection);
  const cancelled = { old: 0, expired: 0 };

  for (let round = 0; round < ROUNDS && pending.length > 0 && !gone(); round += 1) {
    if (round > 0) {
      await sleep(GAP_MS);
      // A record that its own tab finished meanwhile is not there any more.
      const stored = new Set((await candidates()).map((record) => record.id));
      pending = pending.filter((record) => stored.has(record.id));
    }
    const held = await heldUploadIds();
    const next: UploadRecord[] = [];
    const rows: PausedUpload[] = [];
    for (const record of pending) {
      if (held?.has(record.id) ?? false) {
        next.push(record);
        continue;
      }
      const fate = fateOf(record, connection.id, now());
      if (fate === "paused") {
        rows.push(rowOf(record, connection, s3.nameOf(record.key)));
        continue;
      }
      try {
        // Holding the lock, so another tab cannot start continuing it while it is aborted (SE-6).
        const ended = await tryUploadLock(record.id, async () => {
          const current = await uploadStore.get(record.id);
          if (!current) return false;
          await s3.abortUpload(client, { bucket: current.bucket, key: current.key, uploadId: current.uploadId });
          await uploadStore.delete(current.id);
          return true;
        });
        if (!ended.ran) next.push(record);
        else if (ended.value && fate !== "discard") cancelled[fate] += 1;
      } catch {
        next.push(record);
      }
    }
    if (rows.length > 0 && !gone()) useTransfers.getState().addPaused(rows);
    pending = next;
  }

  if (gone() || (cancelled.old === 0 && cancelled.expired === 0)) return;
  await loadCopyGroups("upl");
  if (cancelled.old > 0) notifyToast(t("upl.resume.abortedOld", { count: cancelled.old }));
  if (cancelled.expired > 0) notifyToast(t("upl.resume.expired", { count: cancelled.expired }));
}

/** How long Forget waits for the provider before it removes the records anyway. */
const FORGET_WAIT_MS = 5000;

/**
 * Before Forget this device: abort, best effort and all at once, the stored uploads that these connections may act on and
 * whose keys are open (AC-42.6, SE-9). Afterwards no record is left to do it with. A running upload holds its lock and is
 * stopped by Forget itself. Never fails and never waits longer than `waitMs`.
 */
export async function abortBeforeForget(connections: readonly ConnectionSummary[], waitMs: number = FORGET_WAIT_MS): Promise<void> {
  const work = async () => {
    const [{ uploadStore }, { vault }] = await Promise.all([import("@/lib/storage/uploads"), import("@/lib/storage/vault")]);
    const open = connections.filter((connection) => canWrite(connection) && vault.has(connection.id));
    if (open.length === 0) return;
    const [records, stored] = await Promise.all([uploadStore.list(), vault.saved()]);
    if (records.length === 0) return;
    const saved = new Set(stored.map((entry) => entry.id));
    const { abortStoredUploads } = await import("@/lib/s3");
    await Promise.allSettled(
      records.map(async (record) => {
        const owner = open.find((connection) => belongsTo(record, connection, saved));
        // The record goes with the abort, so Forget can count what is left.
        if (owner) await tryUploadLock(record.id, async () => { if ((await abortStoredUploads(owner, [record])).failed === 0) await uploadStore.delete(record.id); });
      }),
    );
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work().catch(() => undefined), new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); })]);
  clearTimeout(timer);
}
