import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { vault } from "@/lib/storage/vault";
import type { ConnectionSummary } from "@/lib/types";
import { useUsageScan } from "./useUsageScan";

// Folder names and totals come through the keys and go with them (FR-9, FR-90).
const passed = vi.hoisted(() => ({ pages: 0 }));
vi.mock("@/lib/s3", () => ({
  clientFor: () => ({}),
  listUnder: async function* (_client: unknown, { signal }: { signal: AbortSignal }) {
    passed.pages += 1;
    yield [{ key: "private-folder/a.txt", size: 1, etag: "e" }];
    // The next page is on its way when the screen goes.
    await new Promise((_resolve, reject) => { signal.addEventListener("abort", () => { reject(new Error("aborted")); }); });
  },
}));

const connection = { id: "c1", bucket: "photos" } as ConnectionSummary;

describe("FR-90 a lock during a usage scan", () => {
  it("keeps none of the partial result", async () => {
    const first = renderHook(() => useUsageScan(connection));
    first.result.current.start();
    await waitFor(() => { expect(first.result.current.state.usage.objects).toBe(1); });
    vault.lock();
    // The lock screen replaces the app, which cancels the scan.
    first.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = renderHook(() => useUsageScan(connection));
    expect(second.result.current.state.phase).toBe("idle");
    expect(second.result.current.state.usage.objects).toBe(0);
  });
});
