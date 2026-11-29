import { PutObjectCommand } from "@aws-sdk/client-s3";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createBucket, createClient } from "../integration/client";
import { admin } from "../integration/config";
import { allowOrigin } from "./fixture";
import { enterApp, layoutFor } from "./helpers";
import { downloadFrom, expect, test } from "./test";

// AC-37.4, AC-50.9 (SD-5): the links Coffer signs for showing and saving a file ask the provider to answer with
// no-store, so the browser keeps no copy. The objects here carry their own caching header, which the link must override.
// On this loopback http endpoint the viewer reads through the signed API (D-38), so the picture is asked for by the grid
// thumbnail, which signs its link with the same function as the viewer.
const s3 = createClient(admin);
test.afterAll(() => { s3.destroy(); });
const picture = readFileSync(fileURLToPath(new URL("../fixtures/preview/sample.png", import.meta.url)));
const KEEP = "public, max-age=3600";

async function seeded(): Promise<string> {
  const bucket = await createBucket(s3, "e2e-nostore");
  await allowOrigin(s3, bucket);
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: "picture.png", Body: picture, ContentType: "image/png", CacheControl: KEEP }));
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: "note.txt", Body: "x", ContentType: "text/plain", CacheControl: KEEP }));
  return bucket;
}

test("AC-50.9 a picture shown from a signed link is answered with no-store", async ({ page }) => {
  await enterApp(page, "/files", { bucket: await seeded() });
  const answered = page.waitForResponse((response) => response.request().method() === "GET" && response.url().includes("picture.png") && response.url().includes("X-Amz-Signature"), { timeout: 20_000 });
  await page.getByRole("button", { name: "Grid layout" }).click();
  const response = await answered;
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-store");
});

test("AC-37.4 a download link is answered with no-store", async ({ page }, testInfo) => {
  // This small bucket is read ahead in full 800 ms after it opens (AC-23.15). WebKit refuses a request begun while a
  // download is being handed over, without ever sending it, so the download waits for that read (OQ-46).
  const readAhead = page.waitForResponse((response) => {
    const query = new URL(response.url()).searchParams;
    return query.get("list-type") === "2" && query.get("max-keys") === "1000" && !query.has("delimiter");
  });
  await enterApp(page, "/files", { bucket: await seeded() });
  await (await readAhead).finished();
  await page.getByRole("button", { name: "More actions for note.txt" }).first().click();
  const entry = layoutFor(testInfo) === "compact" ? page.getByRole("dialog").getByRole("button", { name: "Download" }) : page.getByRole("menuitem", { name: "Download" });
  const started = await downloadFrom(page, () => entry.click());
  expect(started.suggestedFilename()).toBe("note.txt");
  // The link the browser was handed, asked once more to read the headers of its answer.
  const response = await page.request.get(started.url());
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-store");
});
