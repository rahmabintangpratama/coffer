// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createClient } from "./client";
import { presignDownload } from "./download";
import { presignView } from "./preview";
import { signShareUrl } from "./share";

// AC-37.4 and AC-50.9 (SD-5, C-75): what the signed links ask of the provider. The fixture's answer is checked in e2e.
const client = createClient({ endpoint: "https://s3.example.test", region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: "fake-key", secretAccessKey: "fake-secret" } });
const query = (url: string) => new URL(url).searchParams;

describe("signed links ask for no-store", () => {
  it("AC-50.9 a preview link, with its inline disposition and media type", async () => {
    const asked = query(await presignView(client, { bucket: "b", key: "a.png", name: "a.png", seconds: 60 }));
    expect(asked.get("response-cache-control")).toBe("no-store");
    expect(asked.get("response-content-disposition")).toBe("inline");
    expect(asked.get("response-content-type")).toBe("image/png");
    // Part of what is signed: dropping it would break the signature.
    expect(asked.get("X-Amz-Signature")).not.toBeNull();
  });

  it("AC-37.4 a download link, with its attachment disposition", async () => {
    const asked = query(await presignDownload(client, { bucket: "b", key: "a.txt", filename: "a.txt" }));
    expect(asked.get("response-cache-control")).toBe("no-store");
    expect(asked.get("response-content-disposition")).toMatch(/^attachment;/);
  });

  it("C-75 a share link carries no such override: whoever receives it decides what to keep", async () => {
    const { url } = await signShareUrl(client, { bucket: "b", key: "a.txt", name: "a.txt", seconds: 900 });
    expect(query(url).get("response-cache-control")).toBeNull();
  });
});
