import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as connectionData from "@/lib/storage/connection-data";
import { tabSync } from "@/lib/storage/tabsync";
import { vault } from "@/lib/storage/vault";
import type { ConnectionSummary } from "@/lib/types";
import { useLeftover } from "./leftover";
import { connectionRemoval } from "./removal";
import { useSession } from "./session";
import { useToasts } from "./toast";

const abort = vi.fn((_connection: unknown, records: readonly unknown[]) => Promise.resolve({ aborted: records.length, failed: 0 }));
vi.mock("@/lib/s3", () => ({ abortStoredUploads: (connection: unknown, records: readonly unknown[]) => abort(connection, records) }));

const connection = { id: "c1" } as ConnectionSummary;

describe("AC-11.4 removing a connection reaches the other tabs", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  const spies = () => {
    vi.spyOn(connectionData, "dataOf").mockResolvedValue({ unfinished: [], uploads: [], starred: 0, recent: 0 });
    vi.spyOn(connectionData, "purgeConnectionData").mockResolvedValue();
    return { remove: vi.spyOn(vault, "remove").mockResolvedValue(), post: vi.spyOn(tabSync(), "post") };
  };

  it("locks them once the saved record is gone, and leaves their transfers running", async () => {
    const { remove, post } = spies();
    await connectionRemoval.remove(connection);
    expect(post.mock.calls).toEqual([[{ type: "lock", stop: false }]]);
    expect(remove.mock.invocationCallOrder[0]).toBeLessThan(post.mock.invocationCallOrder[0] ?? 0);
  });

  it("tells them nothing when the removal fails", async () => {
    const { remove, post } = spies();
    remove.mockRejectedValueOnce(new Error("quota"));
    await expect(connectionRemoval.remove(connection)).rejects.toThrow("quota");
    expect(post).not.toHaveBeenCalled();
  });
});

describe("AC-11.8 SE-12 a removal that could not abort every upload says so", () => {
  const LINE = "Some uploads may remain at your provider. A lifecycle rule that aborts incomplete multipart uploads removes them (R2 does this after 7 days).";
  const open = { id: "c1", endpoint: "https://s3.example.test" } as ConnectionSummary;
  const upload = (endpoint = open.endpoint) => ({ id: "u", connectionId: "c1", endpoint, bucket: "b", key: "k", uploadId: "up", partSize: 1, size: 1, parts: [], startedAt: "" });

  beforeEach(() => {
    abort.mockClear();
    useLeftover.getState().dismiss();
    useToasts.setState({ toasts: [] });
    useSession.setState({ connection: open, editing: null });
    vi.spyOn(connectionData, "purgeConnectionData").mockResolvedValue();
    vi.spyOn(vault, "remove").mockResolvedValue();
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const holds = (...uploads: ReturnType<typeof upload>[]) => vi.spyOn(connectionData, "dataOf").mockResolvedValue({ unfinished: [], uploads, starred: 0, recent: 0 });
  const toasts = () => useToasts.getState().toasts.map((toast) => toast.message);

  it("nothing when all were aborted", async () => {
    holds(upload());
    await connectionRemoval.remove(open);
    expect(useLeftover.getState().shown).toBe(false);
    expect(toasts()).toEqual([]);
  });

  it("on the next screen when the open connection goes", async () => {
    holds(upload());
    abort.mockResolvedValueOnce({ aborted: 0, failed: 1 });
    await connectionRemoval.remove(open);
    expect(useLeftover.getState().shown).toBe(true);
    expect(toasts()).toEqual([]);
  });

  it.each([["another connection", { connection: { ...open, id: "other" }, editing: null }], ["an edit that replaces it", { connection: open, editing: open }]])("as a notice when the app stays: %s", async (_what, session) => {
    useSession.setState(session);
    holds(upload());
    abort.mockResolvedValueOnce({ aborted: 0, failed: 1 });
    await connectionRemoval.remove(open);
    expect(toasts()).toEqual([LINE]);
    expect(useLeftover.getState().shown).toBe(false);
  });

  it("counts one recorded at another endpoint as left, without asking the wrong provider", async () => {
    holds(upload("https://old.example.test"));
    await expect(connectionRemoval.remove(open)).resolves.toEqual({ aborted: 0, failed: 1 });
    expect(abort).toHaveBeenCalledWith(open, []);
    expect(useLeftover.getState().shown).toBe(true);
  });
});
