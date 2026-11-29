import type { S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { vault } from "@/lib/storage/vault";
import type { ConnectionSummary } from "@/lib/types";
import { cachedListing, clearInventory, knownCount, noteCount, scopeOf, SMALL_BUCKET_BELOW } from "./inventory";
import { prefetchListing } from "./prefetch";

// AC-23.15, C-72: the listing of a small bucket is read once a connection opens, so the first search is instant.
const connection = { id: "c1", endpoint: "https://s3.example.test", bucket: "photos", prefix: "root/" } as ConnectionSummary;
const send = vi.fn<(command: { input: { Prefix?: string; ContinuationToken?: string } }) => Promise<unknown>>();
const client = { send } as unknown as S3Client;
/** A bucket of `total` keys that answers `size` keys a page. */
const holding = (total: number, size = 1000, between?: () => void) => {
  send.mockReset().mockImplementation(async ({ input }) => {
    await Promise.resolve();
    const from = Number(input.ContinuationToken ?? 0);
    if (from > 0) between?.();
    const count = Math.min(size, total - from);
    const next = from + count;
    return { Contents: Array.from({ length: count }, (_, index) => ({ Key: `root/f${(from + index).toString()}`, Size: 1, ETag: "e" })), IsTruncated: next < total, ...(next < total ? { NextContinuationToken: next.toString() } : {}) };
  });
};
const prefetch = () => prefetchListing(client, connection, new AbortController().signal);

afterEach(() => { send.mockReset(); clearInventory(); });

describe("prefetching a listing", () => {
  it("keeps the listing of a small bucket, under the connection root, and counts it", async () => {
    holding(2400);
    await prefetch();
    expect(send.mock.calls[0]?.[0].input.Prefix).toBe("root/");
    expect(cachedListing(scopeOf(connection))?.objects).toHaveLength(2400);
    expect(knownCount(scopeOf(connection))).toBe(2400);
  });

  it("keeps a bucket one short of the limit, read in five requests", async () => {
    holding(4999);
    await prefetch();
    expect(send).toHaveBeenCalledTimes(5);
    expect(cachedListing(scopeOf(connection))?.objects).toHaveLength(4999);
  });

  for (const [total, size] of [[60_000, 1000], [5000, 1000], [3000, 100]] as const) {
    it(`gives up after at most five requests on ${total.toString()} keys at ${size.toString()} a page, keeping neither a listing nor a count`, async () => {
      holding(total, size);
      await prefetch();
      expect(send.mock.calls.length).toBeLessThanOrEqual(5);
      expect(cachedListing(scopeOf(connection))).toBeUndefined();
      expect(knownCount(scopeOf(connection))).toBeUndefined();
    });
  }

  it("reads nothing when the listing is cached or the bucket is known to be large", async () => {
    holding(10);
    await prefetch();
    await prefetch();
    expect(send).toHaveBeenCalledTimes(1);
    clearInventory();
    noteCount(scopeOf(connection), SMALL_BUCKET_BELOW);
    await prefetch();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps nothing when a lock arrives on the way", async () => {
    holding(2000, 1000, () => { vault.lock(); });
    await prefetch();
    expect(cachedListing(scopeOf(connection))).toBeUndefined();
    expect(knownCount(scopeOf(connection))).toBeUndefined();
  });

  it("says nothing when the provider refuses", async () => {
    send.mockRejectedValue(new Error("denied"));
    await expect(prefetch()).resolves.toBeUndefined();
    expect(cachedListing(scopeOf(connection))).toBeUndefined();
  });
});
