// @vitest-environment node
import "fake-indexeddb/auto";
import { deleteDB } from "idb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JournalEntry } from "@/lib/types";
import { closeSharedDb, DB_NAME, sharedDb, type UploadRecord } from "./db";
import { journalStore } from "./journal-store";
import { OPERATION_LOCK_PREFIX, UPLOAD_LOCK_PREFIX } from "./locks";
import { sweepOrphanRows } from "./sweep";
import { uploadStore } from "./uploads";
import { vault } from "./vault";

// AC-45.6, SE-9: on unlock, rows a removed saved connection left behind go; memory-only rows and live rows stay.
const PASS = "correct horse battery staple";
const keys = { accessKeyId: "AKFAKE", secretAccessKey: "fake-secret-not-real" };
const summary = (id: string, bucket = id) => ({
  id, name: id, providerId: "custom", fields: {}, endpoint: "http://127.0.0.1:9000", region: "us-east-1",
  addressingStyle: "path" as const, bucket, access: "readWrite" as const, createdAt: "2026-11-22T00:00:00.000Z",
});
const entry = (id: string, connectionId: string, bucket = connectionId): JournalEntry => ({
  id, kind: "move", connectionId, endpoint: "http://127.0.0.1:9000", bucket, source: "a/", total: 1, done: 0, status: "interrupted",
  phase: "copying", startedAt: "2026-11-29T00:00:00.000Z", updatedAt: "2026-11-29T00:00:00.000Z",
});
const upload = (id: string, connectionId: string, bucket = connectionId): UploadRecord => ({
  id, connectionId, endpoint: "http://127.0.0.1:9000", bucket, key: "big.bin", uploadId: "u", partSize: 1, size: 2, parts: [], startedAt: "2026-11-29T00:00:00.000Z",
});
let held: string[] = [];
const store = new Map<string, string>();

beforeEach(async () => {
  held = [];
  store.clear();
  (globalThis as { window?: unknown }).window = { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } } };
  vi.stubGlobal("navigator", { locks: { request: <T>(_name: string, task: () => Promise<T>) => task(), query: () => Promise.resolve({ held: held.map((name) => ({ name })), pending: [] }) } });
  await closeSharedDb();
  await deleteDB(DB_NAME);
  for (const id of ["gone", "kept"]) {
    vault.put(id, keys);
    await vault.save(summary(id), PASS);
  }
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vault.lock();
  await closeSharedDb();
  delete (globalThis as { window?: unknown }).window;
});

const ids = async () => {
  const db = await sharedDb();
  return { journal: (await db.getAll("journal")).map((row) => row.id).sort(), uploads: (await db.getAll("uploads")).map((row) => row.id).sort() };
};
/** The other tab removed "gone" while this one kept writing for it (SE-9). */
const removeElsewhere = async () => { await (await sharedDb()).delete("connections", "gone"); };

describe("AC-45.6 the sweep on unlock", () => {
  it("deletes what a saved connection wrote once it is gone, and keeps what other saved connections wrote", async () => {
    await journalStore.put(entry("j-gone", "gone"));
    await uploadStore.put(upload("u-gone", "gone"));
    await journalStore.put(entry("j-kept", "kept"));
    await uploadStore.put(upload("u-kept", "kept"));
    await removeElsewhere();
    await expect(sweepOrphanRows()).resolves.toEqual({ journal: 1, uploads: 1 });
    expect(await ids()).toEqual({ journal: ["j-kept"], uploads: ["u-kept"] });
  });

  it("never touches the rows of a memory-only connection", async () => {
    vault.put("memory", keys);
    await journalStore.put(entry("j-memory", "memory"));
    await uploadStore.put(upload("u-memory", "memory"));
    await sweepOrphanRows();
    expect(await ids()).toEqual({ journal: ["j-memory"], uploads: ["u-memory"] });
  });

  it("keeps rows of a removed connection while their lock is held: the transfer is still running", async () => {
    await journalStore.put(entry("j-gone", "gone"));
    await uploadStore.put(upload("u-gone", "gone"));
    await removeElsewhere();
    held = [`${OPERATION_LOCK_PREFIX}j-gone`, `${UPLOAD_LOCK_PREFIX}u-gone`];
    await sweepOrphanRows();
    expect(await ids()).toEqual({ journal: ["j-gone"], uploads: ["u-gone"] });
  });

  it("keeps rows that a saved connection to the same bucket can still recover or abort", async () => {
    vault.put("twin", keys);
    await vault.save(summary("twin", "gone"), PASS);
    await journalStore.put(entry("j-gone", "gone"));
    await uploadStore.put(upload("u-gone", "gone"));
    await removeElsewhere();
    await sweepOrphanRows();
    expect(await ids()).toEqual({ journal: ["j-gone"], uploads: ["u-gone"] });
  });

  it("keeps rows written before 0.1.2, which do not say whether their connection was saved", async () => {
    const db = await sharedDb();
    await db.put("journal", entry("j-old", "gone"));
    await db.put("uploads", upload("u-old", "gone"));
    await removeElsewhere();
    await sweepOrphanRows();
    expect(await ids()).toEqual({ journal: ["j-old"], uploads: ["u-old"] });
  });

  it("does nothing where it cannot tell which rows are live (no Web Locks)", async () => {
    await journalStore.put(entry("j-gone", "gone"));
    await removeElsewhere();
    vi.stubGlobal("navigator", {});
    await expect(sweepOrphanRows()).resolves.toEqual({ journal: 0, uploads: 0 });
    expect((await ids()).journal).toEqual(["j-gone"]);
  });

  it("marks a row as saved even when written after a lock, by a transfer that holds a lease", async () => {
    vault.lock();
    await journalStore.put(entry("j-late", "gone"));
    expect((await (await sharedDb()).get("journal", "j-late"))?.saved).toBe(true);
  });
});
