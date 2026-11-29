import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTransfers } from "@/features/transfers";
import { loadCopyGroups } from "@/lib/i18n";
import type { UploadRecord } from "@/lib/storage/db";
import type { ConnectionSummary } from "@/lib/types";
import { loadPausedUploads, PAUSED_DAYS } from "./paused-uploads";
import { useToasts } from "./toast";

// FR-42, D-55: what becomes of the stored uploads when a connection opens.
let records: UploadRecord[] = [];
let held: Set<string> | null = new Set<string>();
/** What the store holds for an id when it is read again, alone. */
let stored = (id: string): UploadRecord | undefined => records.find((record) => record.id === id);
/** The ids of the connections saved on this device. */
let saved: string[] = [];
vi.mock("@/lib/storage/vault", () => ({ vault: { saved: () => Promise.resolve(saved.map((id) => ({ id }))), onUnlock: () => () => undefined } }));
const abortUpload = vi.fn<(client: unknown, target: { uploadId: string }) => Promise<void>>();
vi.mock("@/lib/storage/uploads", () => ({
  uploadStore: {
    list: () => Promise.resolve(records),
    get: (id: string) => Promise.resolve(stored(id)),
    delete: (id: string) => { records = records.filter((record) => record.id !== id); return Promise.resolve(); },
  },
}));
/** Locks taken between the look at the held ones and the abort, by another tab. */
let takenSince = new Set<string>();
vi.mock("@/lib/storage/locks", () => ({
  heldUploadIds: () => Promise.resolve(held === null ? null : new Set(held)),
  tryUploadLock: async (id: string, task: () => Promise<unknown>) => (takenSince.has(id) ? { ran: false } : { ran: true, value: await task() }),
}));
vi.mock("@/lib/s3", () => ({
  clientFor: () => ({}),
  abortUpload: (client: unknown, target: { uploadId: string }) => abortUpload(client, target),
  nameOf: (key: string) => key.slice(key.lastIndexOf("/") + 1),
}));

const NOW = Date.parse("2026-11-29T12:00:00Z");
const day = 24 * 3600 * 1000;
const connection: ConnectionSummary = {
  id: "new", name: "n", providerId: "custom", fields: {}, endpoint: "http://127.0.0.1:9000", region: "us-east-1",
  addressingStyle: "path", bucket: "b", access: "readWrite", createdAt: "2026-01-01T00:00:00.000Z",
};
const record = (id: string, over: Partial<UploadRecord> = {}): UploadRecord => ({
  id, connectionId: "old", endpoint: "http://127.0.0.1:9000", bucket: "b", key: `dir/sub/${id}.bin`, uploadId: `up-${id}`, partSize: 8, size: 20,
  parts: [{ partNumber: 1, etag: "e" }], startedAt: new Date(NOW - day).toISOString(), file: { name: `${id}.bin`, lastModified: 1 }, ...over,
});
const old = (id: string) => { const made = record(id); delete made.file; return made; };
const load = (over: Parameters<typeof loadPausedUploads>[1] = {}) => loadPausedUploads(connection, { sleep: () => Promise.resolve(), now: () => NOW, ...over });
const paused = () => useTransfers.getState().paused;
const notices = () => useToasts.getState().toasts.map((toast) => toast.message);
const aborted = () => abortUpload.mock.calls.map(([, target]) => target.uploadId);

beforeEach(async () => {
  await loadCopyGroups("upl");
  records = [];
  saved = [];
  held = new Set();
  takenSince = new Set();
  stored = (id) => records.find((record) => record.id === id);
  abortUpload.mockReset().mockResolvedValue(undefined);
  useTransfers.getState().reset();
  useToasts.setState({ toasts: [] });
});
afterEach(() => { useTransfers.getState().reset(); });

describe("AC-42.1, AC-42.9 and AC-42.11 paused uploads of this endpoint and bucket", () => {
  it("shows one row a file, with how far it got, and opens the panel", async () => {
    useTransfers.getState().setCollapsed(true);
    records = [record("a"), record("b", { parts: [] }), record("c", { bucket: "other" })];
    await load();
    expect(paused().map((row) => [row.id, row.name, row.folder, row.partsDone, row.partsTotal])).toEqual([["a", "a.bin", "dir/sub", 1, 3], ["b", "b.bin", "dir/sub", 0, 3]]);
    expect(useTransfers.getState().collapsed).toBe(false);
    expect(aborted()).toEqual([]);
    expect(records).toHaveLength(3);
    expect(notices()).toEqual([]);
  });

  it("replaces the rows of the connection that was open before", async () => {
    records = [record("a")];
    await load();
    await loadPausedUploads({ ...connection, id: "x", bucket: "empty" }, { now: () => NOW });
    expect(paused()).toEqual([]);
  });

  it("adds nothing once the connection has gone", async () => {
    records = [record("a")];
    const gone = new AbortController();
    gone.abort();
    await load({ signal: gone.signal });
    expect(paused()).toEqual([]);
  });

  it("D-55 a read-only connection shows none and leaves the records", async () => {
    records = [record("a"), old("o")];
    await loadPausedUploads({ ...connection, access: "readOnly" }, { now: () => NOW });
    expect(paused()).toEqual([]);
    expect(aborted()).toEqual([]);
    expect(records).toHaveLength(2);
  });
});

describe("AC-42.13 SE-3 whose upload it is", () => {
  it("never offers or aborts an upload of another saved connection to the same bucket", async () => {
    saved = ["old", "new"];
    records = [record("a", { saved: true }), record("b", { saved: true, discard: true }), record("c", { saved: true, startedAt: new Date(NOW - 8 * day).toISOString() })];
    await load();
    expect(paused()).toEqual([]);
    expect(aborted()).toEqual([]);
    expect(records).toHaveLength(3);
  });

  it("offers a saved connection its own", async () => {
    saved = ["new"];
    records = [record("a", { connectionId: "new", saved: true })];
    await load();
    expect(paused().map((row) => row.id)).toEqual(["a"]);
  });

  it("does not offer one outside the start folder of another connection", async () => {
    records = [record("a"), record("b", { key: "team/b.bin" })];
    await loadPausedUploads({ ...connection, prefix: "team/" }, { now: () => NOW });
    expect(paused().map((row) => row.id)).toEqual(["b"]);
    expect(aborted()).toEqual([]);
  });

  it("aborts, and does not offer, one left by a saved connection that was removed", async () => {
    records = [record("a", { saved: true })];
    await load();
    expect(paused()).toEqual([]);
    expect(aborted()).toEqual(["up-a"]);
    expect(records).toEqual([]);
    expect(notices()).toEqual([]);
  });
});

describe("AC-42.7 uploads from before 0.2.0", () => {
  it("are aborted as before, with one notice that counts them", async () => {
    records = [old("a"), old("b"), record("c")];
    await load();
    expect(aborted()).toEqual(["up-a", "up-b"]);
    expect(paused().map((row) => row.id)).toEqual(["c"]);
    expect(records.map((item) => item.id)).toEqual(["c"]);
    expect(notices()).toEqual(["2 uploads from an earlier version of Coffer were cancelled. Start them again."]);
  });
});

describe("AC-42.8 kept 7 days from when the upload started", () => {
  it("aborts an older one and says so; one just inside stays", async () => {
    expect(PAUSED_DAYS).toBe(7);
    records = [record("old", { startedAt: new Date(NOW - 7 * day - 1000).toISOString() }), record("young", { startedAt: new Date(NOW - 7 * day + 1000).toISOString() })];
    await load();
    expect(aborted()).toEqual(["up-old"]);
    expect(paused().map((row) => row.id)).toEqual(["young"]);
    expect(notices()).toEqual(["1 paused upload was more than 7 days old and was discarded."]);
  });
});

describe("D-55 cancelled or failed uploads whose abort did not get through", () => {
  it("are aborted without a word and never offered", async () => {
    records = [record("a", { discard: true })];
    await load();
    expect(aborted()).toEqual(["up-a"]);
    expect(records).toEqual([]);
    expect(paused()).toEqual([]);
    expect(notices()).toEqual([]);
  });

  it("an abort that keeps failing keeps the record, says nothing and offers nothing", async () => {
    records = [record("a", { discard: true }), old("b")];
    abortUpload.mockRejectedValue(new Error("refused"));
    await load();
    expect(records).toHaveLength(2);
    expect(paused()).toEqual([]);
    expect(notices()).toEqual([]);
  });
});

describe("D-36 uploads that are running", () => {
  it("are left alone while their lock is held", async () => {
    records = [record("a"), old("b")];
    held = new Set(["a", "b"]);
    await load();
    expect(aborted()).toEqual([]);
    expect(paused()).toEqual([]);
  });

  it("a lock that is only being released after a reload is read on a later round", async () => {
    records = [record("a")];
    held = new Set(["a"]);
    await load({ sleep: () => { held = new Set(); return Promise.resolve(); } });
    expect(paused().map((row) => row.id)).toEqual(["a"]);
  });

  it("SE-6 one that another tab takes after the look at the locks is not aborted", async () => {
    records = [record("a", { discard: true }), old("b")];
    takenSince = new Set(["a", "b"]);
    await load();
    expect(aborted()).toEqual([]);
    expect(records).toHaveLength(2);
    expect(notices()).toEqual([]);
  });

  it("SE-6 one that is gone by the time its lock is held is not counted", async () => {
    records = [old("b")];
    stored = () => undefined;
    await load();
    expect(aborted()).toEqual([]);
    expect(notices()).toEqual([]);
  });

  it("one this tab is running is not a paused one", async () => {
    records = [record("a")];
    useTransfers.getState().add([{ id: "a", name: "a.bin", folder: "dir", size: 20, bytesDone: 0, status: "running" }]);
    await load();
    expect(paused()).toEqual([]);
  });
});
