import { canWrite } from "@/features/readonly";
import type { RequestPool } from "@/lib/s3";
import type { UploadRecord } from "@/lib/storage/db";
import { tryUploadLock, withUploadLock } from "@/lib/storage/locks";
import { LockedError, vault } from "@/lib/storage/vault";
import type { UploadBody } from "@/lib/s3/upload";
import type { ConnectionSummary } from "@/lib/types";
import { untilStaying } from "./leaving";
import type { PlannedUpload } from "./plan";
import { type Transfer, useTransfers } from "./store";

/** At most this many files upload at once; their parts share one request pool (technical-spec 7). */
export const MAX_ACTIVE_FILES = 3;

interface Job {
  connection: ConnectionSummary;
  key: string;
  file: UploadBody;
  controller: AbortController | null;
  batch: number;
  onDone: (() => void) | undefined;
  /** Set when the job continues a stored upload (FR-42). */
  resume?: UploadRecord;
}

interface Batch {
  pending: number;
  succeeded: number;
  onDone: (() => void) | undefined;
}

let getConcurrency: () => number = () => 4;
let onContinued: (connection: ConnectionSummary) => void = () => undefined;
/**
 * The app tells the queue how many parts may be in flight (Settings.uploadConcurrency), and what to reload once a
 * continued upload has arrived: no screen is waiting for that one.
 */
export function configureTransfers(options: { getConcurrency: () => number; onContinued?: (connection: ConnectionSummary) => void }): void {
  getConcurrency = options.getConcurrency;
  if (options.onContinued) onContinued = options.onContinued;
}

const jobs = new Map<string, Job>();
const batches = new Map<number, Batch>();
let nextBatch = 1;
let active = 0;
let pool: RequestPool | null = null;

const finishBatch = (id: number, succeeded: boolean) => {
  const batch = batches.get(id);
  if (!batch) return;
  batch.pending -= 1;
  if (succeeded) batch.succeeded += 1;
  if (batch.pending <= 0) {
    batches.delete(id);
    if (batch.succeeded > 0) batch.onDone?.();
  }
};

async function run(id: string, job: Job): Promise<void> {
  const store = useTransfers.getState();
  const controller = new AbortController();
  job.controller = controller;
  const continuing = job.resume !== undefined;
  /** Set inside the lock: the stored upload was ended elsewhere, so there is nothing to do. */
  const outcome: { goneElsewhere: boolean } = { goneElsewhere: false };
  // A continued upload keeps showing what the provider already has until the orchestrator says otherwise.
  store.patch(id, job.resume ? { status: "running" } : { status: "running", bytesDone: 0 });
  try {
    const [s3, { uploadStore }] = await Promise.all([import("@/lib/s3"), import("@/lib/storage/uploads")]);
    const shared = (pool ??= new s3.RequestPool(() => getConcurrency()));
    // The upload runs on a lease: a private copy of the keys and its own client, so a lock lets it finish (C-27) and
    // "Stop transfers and lock" aborts it. The lock below is taken before the record is written and kept until the upload ends,
    // so another tab never sees a record without it (D-36).
    await s3.withLeasedClient(job.connection, async (client, lease) => {
      const stop = () => { controller.abort(); };
      lease.signal.addEventListener("abort", stop, { once: true });
      const options = {
        client,
        bucket: job.connection.bucket ?? "",
        key: job.key,
        body: job.file,
        pool: shared,
        store: uploadStore,
        connection: { id: job.connection.id, endpoint: job.connection.endpoint },
        signal: controller.signal,
        id,
        beforeGiveUp: untilStaying,
        onProgress: (bytesDone: number) => { useTransfers.getState().patch(id, { bytesDone }); },
      };
      try {
        if (!job.resume) {
          await withUploadLock(id, () => s3.uploadObject(options));
          return;
        }
        // Never waited for: another tab that holds the lock is running this very upload (AC-42.6).
        const continued = await tryUploadLock(id, async () => {
          const record = await uploadStore.get(id);
          // Finished or discarded elsewhere since the file was chosen: uploading it now would undo that (SE-5).
          if (!record) {
            outcome.goneElsewhere = true;
            return;
          }
          const onRestart = () => {
            job.resume = undefined;
            useTransfers.getState().patch(id, { restarted: true });
          };
          if ((await s3.resumeUpload({ ...options, record, onRestart })) === "restarted") useTransfers.getState().patch(id, { restarted: true });
        });
        if (!continued.ran) throw Object.assign(new Error("running elsewhere"), { code: "busy" });
      } finally {
        lease.signal.removeEventListener("abort", stop);
      }
    });
    jobs.delete(id);
    if (outcome.goneElsewhere) useTransfers.getState().remove(id);
    else useTransfers.getState().patch(id, { status: "done", bytesDone: job.file.size });
    finishBatch(job.batch, !outcome.goneElsewhere);
    if (continuing) onContinued(job.connection);
  } catch (error) {
    if (error instanceof LockedError) {
      // Locked between the check and the lease: wait for the unlock like any queued upload.
      useTransfers.getState().patch(id, { status: "waiting", bytesDone: 0 });
      return;
    }
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "unknown";
    if (controller.signal.aborted || code === "aborted") {
      // A cancelled upload leaves the panel, with nothing left at the provider.
      useTransfers.getState().remove(id);
      jobs.delete(id);
    } else {
      useTransfers.getState().patch(id, { status: "failed", error: code });
    }
    finishBatch(job.batch, false);
  } finally {
    job.controller = null;
    active -= 1;
    pump();
  }
}

function pump(): void {
  const { transfers } = useTransfers.getState();
  for (const transfer of transfers) {
    if (active >= MAX_ACTIVE_FILES) return;
    if (transfer.status !== "queued") continue;
    const job = jobs.get(transfer.id);
    if (!job || job.controller) continue;
    // No keys while locked: the upload waits for the unlock and holds no lease until then (AC-9.6).
    if (!vault.has(job.connection.id)) {
      useTransfers.getState().patch(transfer.id, { status: "waiting" });
      continue;
    }
    active += 1;
    // Mark it before the async start so the next loop turn does not pick it again.
    useTransfers.getState().patch(transfer.id, { status: "running" });
    void run(transfer.id, job);
  }
}

/** Queue uploads; `onDone` runs once when the whole batch has finished and at least one file arrived. */
export function startUploads(connection: ConnectionSummary, items: readonly PlannedUpload[], folder: string, onDone?: () => void): void {
  // A read-only key uploads nothing (FR-111); the New menu and drops are not offered, and a call that got through stops here.
  if (items.length === 0 || !canWrite(connection)) return;
  const batch = nextBatch++;
  batches.set(batch, { pending: items.length, succeeded: 0, onDone });
  const transfers: Transfer[] = items.map((item) => {
    const id = crypto.randomUUID();
    jobs.set(id, { connection, key: item.key, file: item.file, controller: null, batch, onDone });
    return { id, name: item.name, folder, size: item.file.size, bytesDone: 0, status: "queued" };
  });
  useTransfers.getState().add(transfers);
  pump();
}

/** Continue a stored upload with its file (FR-42). The record names the key; the transfer takes the record's id, which its lock and record go by. */
export function continueUpload(connection: ConnectionSummary, record: UploadRecord, file: UploadBody): void {
  if (!canWrite(connection) || jobs.has(record.id)) return;
  const batch = nextBatch++;
  batches.set(batch, { pending: 1, succeeded: 0, onDone: undefined });
  jobs.set(record.id, { connection, key: record.key, file, controller: null, batch, onDone: undefined, resume: record });
  const name = record.key.slice(record.key.lastIndexOf("/") + 1);
  const folder = record.key.slice(0, Math.max(0, record.key.lastIndexOf("/")));
  const bytesDone = Math.min(record.size, record.parts.length * record.partSize);
  useTransfers.getState().add([{ id: record.id, name, folder, size: record.size, bytesDone, status: "queued", resumed: true }]);
  pump();
}

/** Abort a stored upload that is not running and forget it. Left marked for the next load when the abort fails. */
async function discardStored(connection: ConnectionSummary, record: UploadRecord): Promise<void> {
  const [{ abortStoredUploads }, { uploadStore }] = await Promise.all([import("@/lib/s3"), import("@/lib/storage/uploads")]);
  await tryUploadLock(record.id, async () => {
    const stored = await uploadStore.get(record.id);
    if (!stored) return;
    if ((await abortStoredUploads(connection, [stored])).failed > 0) await uploadStore.put({ ...stored, discard: true });
    else await uploadStore.delete(record.id);
  });
}

/**
 * Cancel one upload: a queued one just leaves; a running one aborts its parts and the multipart upload (AC-41.3). One that
 * continues a stored upload is discarded at the provider too, whether it is running or not (AC-42.4).
 */
export function cancelTransfer(id: string): void {
  const job = jobs.get(id);
  if (!job) {
    useTransfers.getState().remove(id);
    return;
  }
  if (job.controller) {
    job.controller.abort();
    return;
  }
  jobs.delete(id);
  useTransfers.getState().remove(id);
  finishBatch(job.batch, false);
  if (job.resume) void discardStored(job.connection, job.resume).catch(() => undefined);
}

/** Take a failed row out of the panel. A stored upload it was continuing is kept, and offered again at the next load. */
export function dismissTransfer(id: string): void {
  if (!useTransfers.getState().transfers.some((transfer) => transfer.id === id && transfer.resumed === true)) {
    cancelTransfer(id);
    return;
  }
  const job = jobs.get(id);
  jobs.delete(id);
  useTransfers.getState().remove(id);
  if (job) finishBatch(job.batch, false);
}

/** How many uploads of one connection are queued, waiting or running (for the Remove confirmation). */
export function countConnectionTransfers(connectionId: string): number {
  return [...jobs.values()].filter((job) => job.connection.id === connectionId).length;
}

/**
 * Stop every upload of one connection, queued, waiting or running (OQ-37, C-55). A running one aborts its multipart
 * upload and drops its record by itself; the caller waits for its lease to end. Returns how many it stopped.
 */
export function cancelConnectionTransfers(connectionId: string): number {
  // Paused rows go too; the removal itself aborts their uploads (C-55).
  useTransfers.getState().clearPaused(connectionId);
  let stopped = 0;
  for (const [id, job] of [...jobs]) {
    if (job.connection.id !== connectionId) continue;
    cancelTransfer(id);
    stopped += 1;
  }
  return stopped;
}

/** Try a failed upload again from the start (AC-44.2). */
export function retryTransfer(id: string): void {
  const job = jobs.get(id);
  if (!job) return;
  useTransfers.getState().patch(id, { status: "queued", bytesDone: 0 });
  const batch = batches.get(job.batch);
  if (batch) batch.pending += 1;
  else {
    job.batch = nextBatch++;
    batches.set(job.batch, { pending: 1, succeeded: 0, onDone: job.onDone });
  }
  pump();
}

// An unlock lets the waiting uploads go (AC-9.5). They keep their place in the queue.
vault.onUnlock(() => {
  const { transfers, patch } = useTransfers.getState();
  for (const transfer of transfers) if (transfer.status === "waiting") patch(transfer.id, { status: "queued" });
  pump();
});
