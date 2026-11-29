import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { vault } from "@/lib/storage/vault";
import type { ConnectionSummary, FileItem } from "@/lib/types";
import { thumbnailFor } from "./thumbnails";

// Security rules: a presigned URL and what it returns are never kept on the device, and names and contents from the
// bucket go with the keys.
const link = "https://s3.example.test/photos/a.png?X-Amz-Signature=not-real";
vi.mock("@/lib/s3", () => ({ clientFor: () => ({}), mimeOf: () => "image/png", presignView: () => Promise.resolve(link), sniffKind: () => "image" }));

const connection = { id: "c1", bucket: "photos" } as ConnectionSummary;
const file = (key: string) => ({ kind: "file", key, name: key, size: 8, etag: "e", fileKind: "image" }) as FileItem;
const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const revoked = vi.fn<(url: string) => void>();

beforeEach(() => {
  request.mockReset().mockImplementation(() => Promise.resolve(new Response(new Uint8Array([137, 80, 78, 71]))));
  revoked.mockReset();
  vi.stubGlobal("fetch", request);
  URL.createObjectURL = () => "blob:thumb";
  URL.revokeObjectURL = revoked;
});
afterEach(() => { vi.unstubAllGlobals(); vault.lock(); });

describe("M11 thumbnails keep nothing", () => {
  it("asks the browser not to cache the signed link or the picture", async () => {
    await thumbnailFor(connection, file("a.png"));
    expect(request).toHaveBeenCalledWith(link, expect.objectContaining({ cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" }));
  });

  it("drops a picture that arrives after a lock", async () => {
    let answer: () => void = () => undefined;
    request.mockImplementation(() => new Promise((resolve) => { answer = () => { resolve(new Response(new Uint8Array([137, 80, 78, 71]))); }; }));
    const job = thumbnailFor(connection, file("b.png"));
    await vi.waitFor(() => { expect(request).toHaveBeenCalled(); });
    vault.lock();
    answer();
    await expect(job).resolves.toBeNull();
    expect(revoked).toHaveBeenCalledWith("blob:thumb");
  });
});
