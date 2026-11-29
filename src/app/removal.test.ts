import { afterEach, describe, expect, it, vi } from "vitest";
import * as connectionData from "@/lib/storage/connection-data";
import { tabSync } from "@/lib/storage/tabsync";
import { vault } from "@/lib/storage/vault";
import type { ConnectionSummary } from "@/lib/types";
import { connectionRemoval } from "./removal";

vi.mock("@/lib/s3", () => ({ abortStoredUploads: () => Promise.resolve({ aborted: 0, failed: 0 }) }));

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
