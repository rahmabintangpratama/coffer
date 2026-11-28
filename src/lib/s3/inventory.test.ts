import { PutObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it } from "vitest";
import { createClient } from "./client";
import { cachedListing, changesTo, clearInventory, keepListing, knownCount, noteCount } from "./inventory";

const listing = { objects: [], capped: false };
// Nothing listens on port 9: every request fails, which is the point (a failed write may still have been applied).
const client = createClient({ endpoint: "http://127.0.0.1:9", region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: "example", secretAccessKey: "example" }, maxAttempts: 1 });

afterEach(() => { clearInventory(); });

describe("AC-23.9 the session listing is invalidated by Coffer's own changes", () => {
  it("drops the listing of a bucket Coffer writes to, whatever the answer, and keeps the count", async () => {
    keepListing("scope-a", "photos", listing, changesTo("photos"));
    keepListing("scope-b", "other", listing, changesTo("other"));
    noteCount("scope-a", 12);
    await expect(client.send(new PutObjectCommand({ Bucket: "photos", Key: "k", Body: "x" }))).rejects.toThrow();
    expect(cachedListing("scope-a")).toBeUndefined();
    expect(cachedListing("scope-b")).toBe(listing);
    expect(knownCount("scope-a")).toBe(12);
  });

  it("keeps the listing across a read", async () => {
    keepListing("scope-a", "photos", listing, changesTo("photos"));
    await expect(client.send(new ListObjectsV2Command({ Bucket: "photos" }))).rejects.toThrow();
    expect(cachedListing("scope-a")).toBe(listing);
  });

  it("does not keep a listing that a change overtook", async () => {
    const since = changesTo("photos");
    await expect(client.send(new PutObjectCommand({ Bucket: "photos", Key: "k", Body: "x" }))).rejects.toThrow();
    keepListing("scope-a", "photos", listing, since);
    expect(cachedListing("scope-a")).toBeUndefined();
  });
});
