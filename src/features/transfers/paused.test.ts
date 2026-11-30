// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UploadRecord } from "@/lib/storage/db";
import { discardPaused, resumePaused, startOverPaused } from "./paused";
import { cancelTransfer, dismissTransfer, retryTransfer } from "./queue";
import { type PausedUpload, useTransfers } from "./store";

// AC-42.2 to AC-42.6, D-55: continuing and discarding a paused upload, from the row to the orchestrator.
let records = new Map<string, UploadRecord>();
let lockHeld = false;
let changedContent = false;
let hasKeys = true;
const resume = vi.fn<(options: { record: UploadRecord; signal: AbortSignal; key: string }) => Promise<"resumed" | "restarted">>();
const upload = vi.fn<(options: unknown) => Promise<void>>();
const abortStored = vi.fn<(connection: unknown, items: UploadRecord[]) => Promise<{ aborted: number; failed: number }>>();
vi.mock("@/lib/storage/uploads", () => ({
  uploadStore: {
    get: (id: string) => Promise.resolve(records.get(id)),
    put: (record: UploadRecord) => { records.set(record.id, record); return Promise.resolve(); },
    delete: (id: string) => { records.delete(id); return Promise.resolve(); },
  },
}));
vi.mock("@/lib/storage/locks", () => ({
  heldUploadIds: () => Promise.resolve(new Set(lockHeld ? ["u1"] : [])),
  withUploadLock: <T>(_id: string, task: () => Promise<T>) => task(),
  tryUploadLock: async <T>(_id: string, task: () => Promise<T>) => (lockHeld ? { ran: false } : { ran: true, value: await task() }),
}));
vi.mock("@/lib/storage/vault", () => ({ LockedError: TypeError, vault: { has: () => hasKeys, onUnlock: () => () => undefined } }));
vi.mock("@/lib/s3", () => ({
  RequestPool: class { readonly kind = "pool"; },
  checkFile: (record: UploadRecord, file: File) => Promise.resolve(file.name !== record.file?.name || file.size !== record.size ? "other" : changedContent ? "changed" : "same"),
  resumeUpload: (options: { record: UploadRecord; signal: AbortSignal; key: string }) => resume(options),
  uploadObject: (options: unknown) => upload(options),
  abortStoredUploads: (connection: unknown, items: UploadRecord[]) => abortStored(connection, items),
  withLeasedClient: (_connection: unknown, task: (client: unknown, lease: { signal: AbortSignal }) => Promise<unknown>) => task({}, { signal: new AbortController().signal }),
}));

const record: UploadRecord = { id: "u1", connectionId: "c1", endpoint: "e", bucket: "b", key: "backups/big (1).iso", uploadId: "up", partSize: 4, size: 10, parts: [{ partNumber: 1, etag: "a" }], startedAt: "2026-11-28T00:00:00Z", file: { name: "big.iso", lastModified: 1 }, sample: "ab" };
const row: PausedUpload = {
  id: "u1", name: "big (1).iso", folder: "backups", partsDone: 1, partsTotal: 3, record,
  connection: { id: "c1", name: "n", providerId: "custom", fields: {}, endpoint: "e", region: "r", addressingStyle: "path", bucket: "b", access: "readWrite", createdAt: "2026-01-01T00:00:00Z" },
};
const file = (name = "big.iso", size = 10) => new File([new Uint8Array(size)], name);
const state = () => useTransfers.getState();
const settled = () => vi.waitFor(() => { expect(state().transfers.every((transfer) => transfer.status !== "running" && transfer.status !== "queued")).toBe(true); });

beforeEach(() => {
  for (const transfer of state().transfers) dismissTransfer(transfer.id);
  state().reset();
  records = new Map([["u1", record]]);
  lockHeld = false;
  changedContent = false;
  hasKeys = true;
  resume.mockReset().mockResolvedValue("resumed");
  upload.mockReset().mockResolvedValue(undefined);
  abortStored.mockReset().mockResolvedValue({ aborted: 1, failed: 0 });
  state().addPaused([row]);
});

describe("Choose file", () => {
  it("AC-42.3 refuses another file, says so on the row and sends nothing", async () => {
    await resumePaused(row, file("other.iso"));
    expect(state().paused[0]?.problem).toBe("mismatch");
    expect(state().transfers).toEqual([]);
    expect(resume).not.toHaveBeenCalled();
  });

  it("AC-42.2 continues the stored upload under its own id and key, from where it was", async () => {
    resume.mockImplementationOnce(() => new Promise(() => undefined));
    await resumePaused(row, file());
    expect(state().paused).toEqual([]);
    await vi.waitFor(() => { expect(resume).toHaveBeenCalled(); });
    expect(resume.mock.calls[0]?.[0]).toMatchObject({ key: "backups/big (1).iso", record, id: "u1" });
    expect(upload).not.toHaveBeenCalled();
    expect(state().transfers[0]).toMatchObject({ id: "u1", name: "big (1).iso", folder: "backups", size: 10, bytesDone: 4, resumed: true });
    cancelTransfer("u1");
  });

  it("AC-42.5 marks an upload that had to start again", async () => {
    resume.mockResolvedValueOnce("restarted");
    await resumePaused(row, file());
    await settled();
    expect(state().transfers[0]).toMatchObject({ status: "done", restarted: true });
  });

  it("AC-42.6 refuses an upload another tab is running, and leaves its row", async () => {
    lockHeld = true;
    await resumePaused(row, file());
    expect(state().paused[0]?.problem).toBe("busy");
    expect(resume).not.toHaveBeenCalled();
  });

  it("drops the row of an upload that is gone from the store, without uploading", async () => {
    records.clear();
    await resumePaused(row, file());
    expect(state().paused).toEqual([]);
    expect(state().transfers).toEqual([]);
  });

  it("AC-42.6 waits for the unlock when the keys are not there", async () => {
    hasKeys = false;
    await resumePaused(row, file());
    expect(state().transfers[0]?.status).toBe("waiting");
    expect(resume).not.toHaveBeenCalled();
  });
});

describe("AC-42.6 SE-5 an upload finished or discarded elsewhere while this tab held its file", () => {
  it("is not uploaded again; its row leaves", async () => {
    resume.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "network" }));
    await resumePaused(row, file());
    await settled();
    records.clear();
    retryTransfer("u1");
    await vi.waitFor(() => { expect(state().transfers).toEqual([]); });
    expect(upload).not.toHaveBeenCalled();
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("AC-42.5 an upload that this tab started again is still uploaded by Try again", async () => {
    resume.mockImplementationOnce((options) => {
      (options as { onRestart?: () => void }).onRestart?.();
      records.clear();
      return Promise.reject(Object.assign(new Error("x"), { code: "network" }));
    });
    await resumePaused(row, file());
    await settled();
    expect(state().transfers[0]).toMatchObject({ status: "failed", restarted: true });
    retryTransfer("u1");
    await settled();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(state().transfers[0]).toMatchObject({ status: "done" });
  });
});

describe("AC-42.14 a file with other content under the same name, size and time", () => {
  beforeEach(() => { changedContent = true; });

  it("is not continued: the row says so and keeps the file for Start over", async () => {
    const chosen = file();
    await resumePaused(row, chosen);
    expect(state().paused[0]).toMatchObject({ problem: "changed", chosen });
    expect(resume).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it("Start over discards the old upload and uploads the chosen file from the beginning under the same key", async () => {
    await resumePaused(row, file());
    const [shown] = state().paused;
    if (!shown) throw new Error("no row");
    await startOverPaused(shown);
    await settled();
    expect(abortStored).toHaveBeenCalledWith(row.connection, [record]);
    expect(records.size).toBe(0);
    expect(state().paused).toEqual([]);
    expect(resume).not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0]?.[0]).toMatchObject({ key: "backups/big (1).iso" });
  });

  it("Start over keeps the old upload and sends nothing when it cannot be discarded", async () => {
    abortStored.mockResolvedValueOnce({ aborted: 0, failed: 1 });
    await resumePaused(row, file());
    const [shown] = state().paused;
    if (!shown) throw new Error("no row");
    await startOverPaused(shown);
    expect(state().paused[0]?.problem).toBe("discardFailed");
    expect(records.has("u1")).toBe(true);
    expect(upload).not.toHaveBeenCalled();
  });
});

describe("D-55 cancel, dismiss and discard", () => {
  it("cancelling a continued upload that is not running discards it at the provider", async () => {
    resume.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "network" }));
    await resumePaused(row, file());
    await settled();
    expect(state().transfers[0]).toMatchObject({ status: "failed", error: "network" });
    cancelTransfer("u1");
    await vi.waitFor(() => { expect(records.size).toBe(0); });
    expect(abortStored).toHaveBeenCalledWith(row.connection, [record]);
  });

  it("dismissing its failed row keeps the upload", async () => {
    resume.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "network" }));
    await resumePaused(row, file());
    await settled();
    dismissTransfer("u1");
    expect(state().transfers).toEqual([]);
    expect(records.has("u1")).toBe(true);
    expect(abortStored).not.toHaveBeenCalled();
  });

  it("AC-42.4 Discard aborts at the provider and removes the record and the row", async () => {
    await discardPaused(row);
    expect(abortStored).toHaveBeenCalledWith(row.connection, [record]);
    expect(records.size).toBe(0);
    expect(state().paused).toEqual([]);
  });

  it("AC-42.4 keeps the row and says so when the provider cannot be reached", async () => {
    abortStored.mockResolvedValueOnce({ aborted: 0, failed: 1 });
    await discardPaused(row);
    expect(records.has("u1")).toBe(true);
    expect(state().paused[0]?.problem).toBe("discardFailed");
  });

  it("AC-42.6 does not discard under a running upload", async () => {
    lockHeld = true;
    await discardPaused(row);
    expect(abortStored).not.toHaveBeenCalled();
    expect(state().paused[0]?.problem).toBe("busy");
  });
});
