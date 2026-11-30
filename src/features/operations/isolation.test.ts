// @vitest-environment node
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { journalStore } from "@/lib/storage/journal-store";
import { startEntry } from "@/lib/storage/journal";
import type { ConnectionSummary, JournalEntry } from "@/lib/types";
import { discardOperation, forgetQueued, resumeOperation, startOperation } from "./run";
import { belongsHere, useOperations } from "./state";

// FR-45, AU-6, AU-7, AU-12: an interrupted operation stays with its bucket, a removed connection's queued work does not
// start, and Discard acts only on what is stored and not running.
let lockHeld = false;
vi.mock("@/lib/storage/locks", () => ({
  withOperationLock: <T>(_id: string, task: () => Promise<T>) => task(),
  tryOperationLock: async <T>(_id: string, task: () => Promise<T>) => (lockHeld ? { ran: false } : { ran: true, value: await task() }),
  heldOperationIds: () => Promise.resolve(new Set()),
}));
const run = vi.fn((options: { entry: JournalEntry }) => Promise.resolve({ ...options.entry, status: "done" as const }));
vi.mock("@/lib/s3", () => ({ runOperation: (options: { entry: JournalEntry }) => run(options), withLeasedClient: (_c: unknown, task: (client: unknown, lease: { signal: AbortSignal }) => unknown) => task({}, { signal: new AbortController().signal }) }));

const connection = (id: string, over: Partial<ConnectionSummary> = {}): ConnectionSummary => ({ id, name: id, providerId: "custom", fields: {}, endpoint: "https://a.example.test", region: "r", addressingStyle: "path", bucket: "b", access: "readWrite", createdAt: "", ...over });
const stored = (id: string, status: JournalEntry["status"] = "interrupted"): JournalEntry => ({ ...startEntry({ id, kind: "move", connectionId: "a", endpoint: "https://a.example.test", bucket: "b", source: "k", target: "t" }), status });
const hooks = () => ({ notify: vi.fn(), onChanged: vi.fn() });
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

beforeEach(async () => {
  lockHeld = false;
  run.mockClear();
  useOperations.getState().setInterrupted([]);
  for (const entry of await journalStore.list()) await journalStore.delete(entry.id);
});

describe("AC-45.7 AU-6 an entry and the connection that is open", () => {
  it("belongs only to the same endpoint and bucket", () => {
    expect(belongsHere(stored("1"), connection("a"))).toBe(true);
    expect(belongsHere(stored("1"), connection("z", { endpoint: "https://b.example.test" }))).toBe(false);
    expect(belongsHere(stored("1"), connection("z", { bucket: "other" }))).toBe(false);
  });

  it("is never resumed against another endpoint, and sends nothing", async () => {
    await journalStore.put(stored("e1"));
    const h = hooks();
    resumeOperation(connection("z", { endpoint: "https://b.example.test" }), stored("e1"), h);
    await settle();
    expect(run).not.toHaveBeenCalled();
    expect((await journalStore.get("e1"))?.status).toBe("interrupted");
    expect(h.notify).toHaveBeenCalled();
  });
});

describe("AC-45.8 AU-7 a queued operation of a removed connection", () => {
  it("does not start and writes no entry", async () => {
    let release: () => void = () => undefined;
    run.mockImplementationOnce((options) => new Promise((resolve) => { release = () => { resolve({ ...options.entry, status: "done" }); }; }));
    startOperation({ connection: connection("a"), kind: "move", source: "1", target: "2" }, hooks());
    startOperation({ connection: connection("gone"), kind: "move", source: "3", target: "4" }, hooks());
    await settle();
    forgetQueued("gone");
    release();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    expect((await journalStore.list()).filter((entry) => entry.connectionId === "gone")).toEqual([]);
  });
});

describe("AC-45.4 AU-12 Discard", () => {
  it("leaves an operation that another tab is running", async () => {
    await journalStore.put(stored("e2", "running"));
    lockHeld = true;
    await expect(discardOperation(stored("e2"))).resolves.toBe("elsewhere");
    expect((await journalStore.get("e2"))?.status).toBe("running");
  });

  it("does not write over an entry that has finished since", async () => {
    await journalStore.put(stored("e3", "done"));
    await expect(discardOperation(stored("e3"))).resolves.toBe("settled");
    expect((await journalStore.get("e3"))?.status).toBe("done");
  });

  it("discards a stored interrupted one", async () => {
    await journalStore.put(stored("e4"));
    await expect(discardOperation(stored("e4"))).resolves.toBe("discarded");
    expect((await journalStore.get("e4"))?.status).toBe("discarded");
  });
});
