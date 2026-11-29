import type { S3Client } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { vault } from "@/lib/storage/vault";
import type { ConnectionSummary } from "@/lib/types";
import { bucketChanged, cachedListing, clearInventory, knownCount, noteCount, scopeOf, SMALL_BUCKET_BELOW } from "./inventory";
import { connectionOpened, PREFETCH_REQUESTS, prefetchListing } from "./prefetch";

// AC-23.15, C-74: the listing of a bucket known to be small is read ahead, within a budget per opened connection.
const connection = { id: "c1", endpoint: "https://s3.example.test", bucket: "photos", prefix: "root/" } as ConnectionSummary;
const scope = scopeOf(connection);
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

beforeEach(() => { connectionOpened(scope); });
afterEach(() => { send.mockReset(); clearInventory(); });

describe("when it runs", () => {
  it("reads nothing while the object count is unknown", async () => {
    holding(10);
    await expect(prefetch()).resolves.toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("reads nothing for a bucket known to hold 5,000 objects or more", async () => {
    holding(10);
    noteCount(scope, SMALL_BUCKET_BELOW);
    await prefetch();
    expect(send).not.toHaveBeenCalled();
  });

  it("reads the listing of a bucket known to be small, under the connection root", async () => {
    holding(2400);
    noteCount(scope, 2400);
    await expect(prefetch()).resolves.toBe(true);
    expect(send.mock.calls[0]?.[0].input.Prefix).toBe("root/");
    expect(send).toHaveBeenCalledTimes(3);
    expect(cachedListing(scope)?.objects).toHaveLength(2400);
  });

  it("reads nothing while the listing is cached, and one listing when asked twice at once", async () => {
    holding(10);
    noteCount(scope, 10);
    await Promise.all([prefetch(), prefetch()]);
    await prefetch();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe(`at most ${PREFETCH_REQUESTS.toString()} requests for one opened connection`, () => {
  it("refills a dropped listing only while the budget lasts, and starts again when the connection is opened", async () => {
    holding(2500);
    noteCount(scope, 2500);
    await prefetch();
    bucketChanged("photos");
    // Three of five are spent; three more would be needed.
    await expect(prefetch()).resolves.toBe(false);
    expect(send).toHaveBeenCalledTimes(3);
    connectionOpened(scope);
    await expect(prefetch()).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(6);
  });

  it("stops at the budget when the bucket has grown past what was counted, and keeps nothing", async () => {
    holding(60_000);
    noteCount(scope, 900);
    await prefetch();
    await prefetch();
    expect(send).toHaveBeenCalledTimes(PREFETCH_REQUESTS);
    expect(cachedListing(scope)).toBeUndefined();
    expect(knownCount(scope)).toBe(900);
  });

  it("keeps a bucket one short of the limit, read in five requests", async () => {
    holding(4999);
    noteCount(scope, 4999);
    await prefetch();
    expect(send).toHaveBeenCalledTimes(5);
    expect(cachedListing(scope)?.objects).toHaveLength(4999);
  });
});

describe("what it keeps", () => {
  it("keeps nothing when a lock arrives on the way", async () => {
    holding(2000, 1000, () => { vault.lock(); });
    noteCount(scope, 2000);
    await prefetch();
    expect(cachedListing(scope)).toBeUndefined();
  });

  it("says nothing when the provider refuses", async () => {
    send.mockRejectedValue(new Error("denied"));
    noteCount(scope, 5);
    await expect(prefetch()).resolves.toBe(false);
    expect(cachedListing(scope)).toBeUndefined();
  });
});
