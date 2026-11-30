import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AbortMultipartUploadCommand, CreateMultipartUploadCommand, GetObjectCommand, HeadObjectCommand, ListMultipartUploadsCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { type Page } from "@playwright/test";
import { expect, reloadPage, test } from "./test";
import { createClient } from "../integration/client";
import { admin } from "../integration/config";
import { E2E_BUCKET } from "./fixture";
import { axeFor, connectCustom, enterApp, goToRoute, layoutFor, openBucket, type Layout } from "./helpers";
import { scratchPrefix } from "./scratch";

// M4: New menu, folder and file upload, conflicts and the transfer panel (FR-35, FR-40, FR-41, FR-43, FR-44), and
// continuing an upload after a reload (FR-42).
const s3 = createClient(admin);
test.afterAll(() => { s3.destroy(); });

const MIB = 1024 * 1024;
const unique = () => scratchPrefix("e2e-up");

async function keysUnder(prefix: string): Promise<string[]> {
  const listed = await s3.send(new ListObjectsV2Command({ Bucket: E2E_BUCKET, Prefix: prefix }));
  return (listed.Contents ?? []).map((object) => object.Key ?? "").sort();
}
// Scoped to the test's own folder: specs run in parallel against one bucket, and another test's upload in flight must not count.
const incompleteIn = async (folder: string) => ((await s3.send(new ListMultipartUploadsCommand({ Bucket: E2E_BUCKET, Prefix: `${folder}/` }))).Uploads ?? []).length;

async function openFolder(page: Page, folder: string): Promise<void> {
  await page.evaluate((hash) => { window.location.hash = hash; }, `#/files/${folder}`);
  await expect(page.getByRole("heading", { name: /This folder is empty|has no files yet/ })).toBeVisible({ timeout: 15_000 });
}

/** Slow every part request so an upload can be seen and interrupted while it runs. */
async function slowParts(page: Page, ms = 1500): Promise<void> {
  await page.route(/partNumber=/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.continue().catch(() => undefined);
  });
}

/** A sparse file on disk: setInputFiles refuses buffers over 50 MB, and the bytes themselves do not matter. */
function bigFile(name: string, mib: number): string {
  const path = join(mkdtempSync(join(tmpdir(), "coffer-big-")), name);
  writeFileSync(path, "");
  truncateSync(path, mib * MIB);
  return path;
}

const filesInput = (page: Page) => page.getByTestId("upload-files-input");

test.describe("upload", () => {
  let folder = "";
  test.beforeEach(async ({ page }) => {
    folder = unique();
    await enterApp(page, "/files");
    await openFolder(page, folder);
  });

  test("AC-40.1 uploads files into the current folder and the list shows them", async ({ page }) => {
    await filesInput(page).setInputFiles([
      { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("alpha") },
      { name: "empty.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(0) },
    ]);
    await expect(page.getByRole("heading", { level: 2, name: "Uploaded 2 items" })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-component="FileRow"], [data-component="FileTile"]').filter({ hasText: "a.txt" }).first()).toBeVisible();
    expect(await keysUnder(`${folder}/`)).toEqual([`${folder}/a.txt`, `${folder}/empty.bin`]);
    const body = await s3.send(new GetObjectCommand({ Bucket: E2E_BUCKET, Key: `${folder}/a.txt` }));
    expect(await body.Body?.transformToString()).toBe("alpha");
  });

  test("AC-35.4 an empty folder offers Upload files, Upload folder and New folder, and its Upload files works", async ({ page }, testInfo) => {
    const actions = page.getByRole("group", { name: "Add to this folder" });
    await expect(actions.getByRole("button", { name: "Upload files" })).toBeVisible();
    await expect(actions.getByRole("button", { name: "Upload folder" })).toBeVisible();
    if (layoutFor(testInfo) !== "compact") await expect(page.getByText("Drag files here", { exact: false })).toBeVisible();
    else await expect(page.getByText("Upload files or a folder, or create a folder.")).toBeVisible();
    await page.getByTestId("empty-upload-files-input").setInputFiles([{ name: "first.txt", mimeType: "text/plain", buffer: Buffer.from("1") }]);
    await expect(page.locator('[data-component="FileRow"], [data-component="FileTile"]').filter({ hasText: "first.txt" }).first()).toBeVisible({ timeout: 30_000 });
    expect(await keysUnder(`${folder}/`)).toEqual([`${folder}/first.txt`]);
  });

  test("AC-35.4 New folder in the empty state opens the dialog", async ({ page }) => {
    await page.getByRole("group", { name: "Add to this folder" }).getByRole("button", { name: "New folder" }).click();
    await expect(page.getByRole("dialog", { name: "New folder" })).toBeVisible();
  });

  test("AC-40.1 a folder upload keeps its nested structure", async ({ page }) => {
    const root = mkdtempSync(join(tmpdir(), "coffer-up-"));
    mkdirSync(join(root, "photos", "2026"), { recursive: true });
    writeFileSync(join(root, "photos", "top.txt"), "top");
    writeFileSync(join(root, "photos", "2026", "deep.txt"), "deep");
    await page.getByTestId("upload-folder-input").setInputFiles(join(root, "photos"));
    await expect(page.getByRole("heading", { level: 2, name: "Uploaded 2 items" })).toBeVisible({ timeout: 30_000 });
    expect(await keysUnder(`${folder}/`)).toEqual([`${folder}/photos/2026/deep.txt`, `${folder}/photos/top.txt`]);
  });

  test("AC-40.4 a name the bucket cannot store is reported before any upload starts", async ({ page }) => {
    await filesInput(page).setInputFiles({ name: `${"x".repeat(1100)}.txt`, mimeType: "text/plain", buffer: Buffer.from("x") });
    await expect(page.getByText(/can’t be uploaded: its name is too long/)).toBeVisible();
    await expect(page.locator('[data-component="TransferPanel"]')).toHaveCount(0);
    expect(await keysUnder(`${folder}/`)).toEqual([]);
  });

  test("AC-40.2 dropping files shows the overlay and uploads them", async ({ page }) => {
    const section = page.locator('[data-component="FilesScreen"]');
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(["dropped"], "dropped.txt", { type: "text/plain" }));
      return data;
    });
    await section.dispatchEvent("dragenter", { dataTransfer: transfer });
    await expect(page.getByText(/^Drop files to upload them to/)).toBeVisible();
    await section.dispatchEvent("drop", { dataTransfer: transfer });
    await expect(page.getByText(/^Drop files to upload them to/)).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 2, name: "Uploaded 1 item" })).toBeVisible({ timeout: 30_000 });
    expect(await keysUnder(`${folder}/`)).toEqual([`${folder}/dropped.txt`]);
  });

  test("AC-35.1 and AC-35.2 New folder writes a placeholder and rejects bad names", async ({ page }, testInfo) => {
    const layout: Layout = layoutFor(testInfo);
    await page.getByRole("button", { name: "New", exact: true }).click();
    if (layout === "compact") await page.getByRole("dialog").getByRole("button", { name: "New folder" }).click();
    else await page.getByRole("menuitem", { name: "New folder" }).click();
    const dialog = page.getByRole("dialog", { name: "New folder" });
    await dialog.getByLabel("Folder name").fill("a/b");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog.getByText("Names can’t contain slashes. Use Move to change folders.")).toBeVisible();
    await dialog.getByLabel("Folder name").fill("reports");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(page.locator('[data-component="FileRow"], [data-component="FolderTile"]').filter({ hasText: "reports" }).first()).toBeVisible({ timeout: 15_000 });
    expect(await keysUnder(`${folder}/`)).toEqual([`${folder}/reports/`]);
  });

  test("a running upload shows a progressbar with text and passes axe", async ({ page }) => {
    await slowParts(page, 2500);
    await filesInput(page).setInputFiles(bigFile("big.bin", 40));
    const bar = page.getByRole("progressbar", { name: "big.bin" });
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAttribute("aria-valuetext", /./);
    const result = await axeFor(page).include('[data-component="TransferPanel"]').analyze();
    expect(result.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
    await page.getByRole("button", { name: "Cancel upload: big.bin" }).click();
    await expect(bar).toHaveCount(0);
  });

  test("AC-41.3 cancel aborts the multipart upload at the provider", async ({ page }) => {
    await slowParts(page);
    await filesInput(page).setInputFiles(bigFile("cancel.bin", 60));
    await expect.poll(() => incompleteIn(folder), { timeout: 20_000 }).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Cancel upload: cancel.bin" }).click();
    await expect(page.getByRole("progressbar", { name: "cancel.bin" })).toHaveCount(0);
    await expect.poll(() => incompleteIn(folder), { timeout: 20_000 }).toBe(0);
    expect(await keysUnder(`${folder}/`)).toEqual([]);
  });

});

test.describe("resume after a reload (FR-42)", () => {
  const PASS = "correct horse battery staple";
  const MODIFIED = new Date("2026-11-20T10:00:00Z");

  /** A 40 MiB file of random bytes (five parts of 8 MiB), with a modified time of its own. */
  function film(name: string, content: Buffer = randomBytes(40 * MIB), modified: Date = MODIFIED): { path: string; content: Buffer } {
    const path = join(mkdtempSync(join(tmpdir(), "coffer-film-")), name);
    writeFileSync(path, content);
    utimesSync(path, modified, modified);
    return { path, content };
  }

  /** The stored upload records, as the app wrote them. */
  const stored = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<{ key: string; uploadId: string; parts: unknown[] }[]>((resolve, reject) => {
          const open = indexedDB.open("coffer");
          open.onerror = () => { reject(new Error("open")); };
          open.onsuccess = () => {
            const request = open.result.transaction("uploads").objectStore("uploads").getAll();
            request.onsuccess = () => { resolve(request.result as { key: string; uploadId: string; parts: unknown[] }[]); };
          };
        }),
    );

  /** Start uploading the file and stop it after two parts: parts 3 and later are never answered until the page goes. */
  async function startAndCut(page: Page, folder: string, path: string): Promise<void> {
    await page.route(/partNumber=/, async (route) => {
      if (Number(new URL(route.request().url()).searchParams.get("partNumber")) <= 2) await route.continue().catch(() => undefined);
      else await new Promise<void>(() => undefined);
    });
    await filesInput(page).setInputFiles(path);
    await expect.poll(async () => (await stored(page)).find((record) => record.key.startsWith(`${folder}/`))?.parts.length ?? 0, { timeout: 30_000 }).toBe(2);
    await reloadPage(page);
    await page.unroute(/partNumber=/);
  }

  const panel = (page: Page) => page.locator('[data-component="TransferPanel"]');

  test("AC-42.1 to AC-42.3, AC-42.10 and AC-42.11 an upload cut off by a reload continues with the same file only", async ({ page }) => {
    test.setTimeout(120_000);
    const folder = unique();
    await enterApp(page, "/files");
    await openFolder(page, folder);
    const { path, content } = film("film.mp4");
    await startAndCut(page, folder, path);
    // The session was only in memory: the same endpoint and bucket are connected again, and the panel opens by itself.
    await connectCustom(page);
    await openBucket(page);
    await expect(panel(page).getByText("Upload paused when the page reloaded")).toBeVisible({ timeout: 30_000 });
    await expect(panel(page).getByText(/stopped at part 3 of 5/)).toBeVisible();
    expect((await axeFor(page).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
    await panel(page).getByRole("button", { name: "Collapse" }).click();
    await expect(panel(page).getByTestId("paused-badge")).toContainText("1 paused upload");
    await panel(page).getByRole("button", { name: "Show" }).click();

    const parts: number[] = [];
    page.on("request", (request) => {
      const part = new URL(request.url()).searchParams.get("partNumber");
      if (request.method() === "PUT" && part !== null) parts.push(Number(part));
    });
    // The same name and size, changed since: refused, and nothing is sent.
    await panel(page).getByTestId("resume-file").setInputFiles(film("film.mp4", content, new Date("2026-11-21T10:00:00Z")).path);
    await expect(panel(page).getByRole("alert")).toContainText("That isn’t the same file.");
    expect(parts).toEqual([]);

    await panel(page).getByTestId("resume-file").setInputFiles(path);
    await expect(panel(page).getByRole("heading", { level: 2, name: "Uploaded 1 item" })).toBeVisible({ timeout: 60_000 });
    expect([...parts].sort()).toEqual([3, 4, 5]);
    const object = await s3.send(new GetObjectCommand({ Bucket: E2E_BUCKET, Key: `${folder}/film.mp4` }));
    expect(Buffer.from((await object.Body?.transformToByteArray()) ?? []).equals(content)).toBe(true);
    expect(await incompleteIn(folder)).toBe(0);
    expect(await stored(page)).toEqual([]);
  });

  test("AC-42.14 SE-1 other content under the same name, size and time is refused at each sample, and Start over uploads it", async ({ page }) => {
    test.setTimeout(150_000);
    const folder = unique();
    await enterApp(page, "/files");
    await openFolder(page, folder);
    const { path, content } = film("twin.mp4");
    await startAndCut(page, folder, path);
    await connectCustom(page);
    await openBucket(page);
    await expect(panel(page).getByText(/stopped at part 3 of 5/)).toBeVisible({ timeout: 30_000 });
    const parts: number[] = [];
    page.on("request", (request) => {
      const part = new URL(request.url()).searchParams.get("partNumber");
      if (request.method() === "PUT" && part !== null) parts.push(Number(part));
    });
    const size = content.length;
    let other = content;
    for (const at of [0, Math.floor(size / 2), size - 1]) {
      other = Buffer.from(content);
      other[at] = (other[at] ?? 0) ^ 0xff;
      // Away and back, so each round is seen to raise the message itself.
      await panel(page).getByTestId("resume-file").setInputFiles(film("other.mp4", other).path);
      await expect(panel(page).getByRole("alert")).toContainText("That isn’t the same file.");
      await panel(page).getByTestId("resume-file").setInputFiles(film("twin.mp4", other).path);
      await expect(panel(page).getByRole("alert")).toContainText("has other content than when the upload started");
    }
    expect(parts).toEqual([]);
    expect(await incompleteIn(folder)).toBe(1);
    expect((await axeFor(page).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
    await panel(page).getByRole("button", { name: "Start over: twin.mp4" }).click();
    await expect(panel(page).getByRole("heading", { level: 2, name: "Uploaded 1 item" })).toBeVisible({ timeout: 60_000 });
    expect([...parts].sort()).toEqual([1, 2, 3, 4, 5]);
    const object = await s3.send(new GetObjectCommand({ Bucket: E2E_BUCKET, Key: `${folder}/twin.mp4` }));
    expect(Buffer.from((await object.Body?.transformToByteArray()) ?? []).equals(other)).toBe(true);
    expect(await incompleteIn(folder)).toBe(0);
    expect(await stored(page)).toEqual([]);
  });

  test("AC-11.8 SE-12 Forget while locked says that some uploads may remain at the provider", async ({ page }) => {
    test.setTimeout(120_000);
    const folder = unique();
    await enterApp(page, "/files", { passphrase: PASS });
    await openFolder(page, folder);
    await startAndCut(page, folder, film("left.bin").path);
    await page.getByRole("button", { name: "Forget this device" }).click();
    const dialog = page.getByRole("dialog", { name: "Forget this device?" });
    await dialog.getByLabel("Type 1 to confirm").fill("1");
    await dialog.getByRole("button", { name: "Forget this device" }).click();
    const line = page.getByText(/^Some uploads may remain at your provider\./);
    await expect(line).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Connect a bucket" })).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");
    expect((await axeFor(page).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
    // Nothing could abort it, which is what the line is about.
    expect(await incompleteIn(folder)).toBe(1);
    await reloadPage(page);
    await expect(page.getByRole("button", { name: "Connect a bucket" })).toBeVisible();
    await expect(line).toHaveCount(0);
  });

  test("AC-42.15 an upload recorded without a sample can only be discarded", async ({ page }) => {
    test.setTimeout(120_000);
    const folder = unique();
    await enterApp(page, "/files");
    await openFolder(page, folder);
    await startAndCut(page, folder, film("unsampled.bin").path);
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("coffer");
          open.onerror = () => { reject(new Error("open")); };
          open.onsuccess = () => {
            const transaction = open.result.transaction("uploads", "readwrite");
            const all = transaction.objectStore("uploads").getAll();
            all.onsuccess = () => {
              for (const record of all.result as { sample?: unknown }[]) {
                delete record.sample;
                transaction.objectStore("uploads").put(record);
              }
              transaction.oncomplete = () => { resolve(); };
            };
          };
        }),
    );
    await connectCustom(page);
    await openBucket(page);
    await expect(panel(page).getByText(/can’t be continued: an earlier version of Coffer started it/)).toBeVisible({ timeout: 30_000 });
    await expect(panel(page).getByRole("button", { name: /Choose file/ })).toHaveCount(0);
    expect(await incompleteIn(folder)).toBe(1);
    await panel(page).getByRole("button", { name: "Discard: unsampled.bin" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect.poll(() => incompleteIn(folder), { timeout: 20_000 }).toBe(0);
    expect(await stored(page)).toEqual([]);
  });

  test("AC-42.4 and AC-42.6 a saved connection shows it after the unlock, and Discard leaves nothing at the provider", async ({ page }) => {
    test.setTimeout(120_000);
    const folder = unique();
    await enterApp(page, "/files", { passphrase: PASS });
    await openFolder(page, folder);
    const { path } = film("scrap.bin");
    await startAndCut(page, folder, path);
    // Locked: nothing is offered and nothing is touched.
    await expect(page.getByRole("heading", { level: 1, name: "Unlock your connections" })).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    expect(await incompleteIn(folder)).toBe(1);
    await page.getByLabel("Passphrase", { exact: true }).fill(PASS);
    await page.getByRole("button", { name: "Unlock", exact: true }).click();
    await panel(page).getByRole("button", { name: "Discard: scrap.bin" }).click({ timeout: 30_000 });
    await expect(panel(page)).toHaveCount(0);
    await expect.poll(() => incompleteIn(folder), { timeout: 20_000 }).toBe(0);
    expect(await stored(page)).toEqual([]);
    expect(await keysUnder(`${folder}/`)).toEqual([]);
  });

  test("AC-42.5 an upload the provider no longer has starts again, and says so", async ({ page }) => {
    test.setTimeout(120_000);
    const folder = unique();
    await enterApp(page, "/files");
    await openFolder(page, folder);
    const { path, content } = film("again.bin");
    await startAndCut(page, folder, path);
    const [record] = await (async () => { await connectCustom(page); await openBucket(page); return stored(page); })();
    if (!record) throw new Error("no record");
    await expect(panel(page).getByText(/stopped at part 3 of 5/)).toBeVisible({ timeout: 30_000 });
    await s3.send(new AbortMultipartUploadCommand({ Bucket: E2E_BUCKET, Key: record.key, UploadId: record.uploadId }));
    // The provider answers the list of a lost upload with a 404, which the app expects.
    await panel(page).getByTestId("resume-file").setInputFiles(path);
    await expect(panel(page).getByText("Your provider no longer had this upload, so it started again.")).toBeVisible({ timeout: 60_000 });
    await expect(panel(page).getByRole("heading", { level: 2, name: "Uploaded 1 item" })).toBeVisible({ timeout: 60_000 });
    const head = await s3.send(new HeadObjectCommand({ Bucket: E2E_BUCKET, Key: record.key }));
    expect(head.ContentLength).toBe(content.length);
    expect(await incompleteIn(folder)).toBe(0);
  });

  test("AC-42.8 SE guard: the 7 day abort ends only uploads Coffer recorded", async ({ page }) => {
    test.setTimeout(120_000);
    const folder = unique();
    await enterApp(page, "/files");
    await openFolder(page, folder);
    await startAndCut(page, folder, film("expired.bin").path);
    // Another client's unfinished uploads in the same bucket: one beside Coffer's, one under the very same key.
    const others: string[] = [];
    for (const name of ["expired.bin", "theirs.bin"]) {
      const { UploadId = "" } = await s3.send(new CreateMultipartUploadCommand({ Bucket: E2E_BUCKET, Key: `${folder}/${name}` }));
      others.push(UploadId);
    }
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("coffer");
          open.onerror = () => { reject(new Error("open")); };
          open.onsuccess = () => {
            const transaction = open.result.transaction("uploads", "readwrite");
            const all = transaction.objectStore("uploads").getAll();
            all.onsuccess = () => {
              for (const record of all.result as { startedAt: string }[]) transaction.objectStore("uploads").put({ ...record, startedAt: new Date(Date.now() - 8 * 86_400_000).toISOString() });
              transaction.oncomplete = () => { resolve(); };
            };
          };
        }),
    );
    const [ours] = await stored(page);
    if (!ours) throw new Error("no record");
    const aborted: string[] = [];
    const listings: string[] = [];
    page.on("request", (request) => {
      const query = new URL(request.url()).searchParams;
      if (request.method() === "DELETE" && query.has("uploadId")) aborted.push(query.get("uploadId") ?? "");
      if (request.method() === "GET" && query.has("uploads")) listings.push(request.url());
    });
    await connectCustom(page);
    await openBucket(page);
    await expect(page.getByText("1 paused upload was more than 7 days old and was discarded.")).toBeVisible({ timeout: 30_000 });
    const left = (await s3.send(new ListMultipartUploadsCommand({ Bucket: E2E_BUCKET, Prefix: `${folder}/` }))).Uploads ?? [];
    expect(left.map((upload) => upload.UploadId).sort()).toEqual([...others].sort());
    expect(listings).toEqual([]);
    expect(aborted).toEqual([ours.uploadId]);
  });

  test("AC-42.7 an upload recorded without its file, as before 0.2.0, is cancelled with one notice", async ({ page }) => {
    test.setTimeout(120_000);
    const folder = unique();
    await enterApp(page, "/files");
    await openFolder(page, folder);
    await startAndCut(page, folder, film("old.bin").path);
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("coffer");
          open.onerror = () => { reject(new Error("open")); };
          open.onsuccess = () => {
            const transaction = open.result.transaction("uploads", "readwrite");
            const all = transaction.objectStore("uploads").getAll();
            all.onsuccess = () => {
              for (const record of all.result as { file?: unknown }[]) {
                delete record.file;
                transaction.objectStore("uploads").put(record);
              }
              transaction.oncomplete = () => { resolve(); };
            };
          };
        }),
    );
    await connectCustom(page);
    await openBucket(page);
    await expect(page.getByText("1 upload from an earlier version of Coffer was cancelled. Start it again.")).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => incompleteIn(folder), { timeout: 20_000 }).toBe(0);
    await expect(panel(page)).toHaveCount(0);
    await goToRoute(page, `/files/${folder}`);
    expect(await stored(page)).toEqual([]);
  });
});

test("D-36 reloading a second tab does not abort an upload that is still running in the first", async ({ page, context }) => {
  test.setTimeout(120_000);
  const folder = unique();
  await enterApp(page, "/files");
  await openFolder(page, folder);
  // Each part waits 4 s, so the upload is still running while the second tab loads.
  await slowParts(page, 4000);
  await filesInput(page).setInputFiles(bigFile("shared.bin", 40));
  await expect.poll(() => incompleteIn(folder), { timeout: 20_000 }).toBeGreaterThan(0);

  const other = await context.newPage();
  await enterApp(other, "/files");
  await expect(other.getByRole("grid").or(other.getByRole("heading", { name: /This folder is empty|has no files yet/ }))).toBeVisible({ timeout: 30_000 });
  // The second tab found the stored record, saw its lock held and left it alone; a reload of that tab does the same.
  await reloadPage(other);
  await other.close();

  await expect(page.getByRole("heading", { level: 2, name: "Uploaded 1 item" })).toBeVisible({ timeout: 90_000 });
  const head = await s3.send(new HeadObjectCommand({ Bucket: E2E_BUCKET, Key: `${folder}/shared.bin` }));
  expect(head.ContentLength).toBe(40 * MIB);
  expect(await incompleteIn(folder)).toBe(0);
});

test.describe("conflicts (FR-43)", () => {
  let folder = "";
  test.beforeEach(async ({ page }) => {
    folder = unique();
    for (const name of ["a.txt", "b.txt"]) await s3.send(new PutObjectCommand({ Bucket: E2E_BUCKET, Key: `${folder}/${name}`, Body: "old" }));
    await enterApp(page, "/files");
    await page.evaluate((hash) => { window.location.hash = hash; }, `#/files/${folder}`);
    await expect(page.locator('[data-component="FileRow"], [data-component="FileTile"]').filter({ hasText: "a.txt" }).first()).toBeVisible({ timeout: 15_000 });
  });

  const batch = [
    { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("new-a") },
    { name: "b.txt", mimeType: "text/plain", buffer: Buffer.from("new-b") },
    { name: "c.txt", mimeType: "text/plain", buffer: Buffer.from("new-c") },
  ];
  const read = async (key: string) => (await (await s3.send(new GetObjectCommand({ Bucket: E2E_BUCKET, Key: key }))).Body?.transformToString()) ?? "";

  test("AC-43.1 and AC-43.2 Keep both with Apply to all saves the new files as name (1).ext", async ({ page }) => {
    await filesInput(page).setInputFiles(batch);
    const dialog = page.getByRole("dialog", { name: "This file already exists" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(`${folder.split("/").at(-1) ?? ""} already has a.txt.`)).toBeVisible();
    await dialog.getByRole("radio", { name: /Keep both/ }).check();
    await dialog.getByLabel("Apply to all 2 conflicts").check();
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Uploaded 3 items" })).toBeVisible({ timeout: 30_000 });
    expect(await keysUnder(`${folder}/`)).toEqual([`${folder}/a (1).txt`, `${folder}/a.txt`, `${folder}/b (1).txt`, `${folder}/b.txt`, `${folder}/c.txt`]);
    expect(await read(`${folder}/a.txt`)).toBe("old");
    expect(await read(`${folder}/a (1).txt`)).toBe("new-a");
  });

  test("AC-43.3 Replace overwrites the old file with the new one", async ({ page }) => {
    await filesInput(page).setInputFiles(batch);
    const dialog = page.getByRole("dialog", { name: "This file already exists" });
    await dialog.getByRole("radio", { name: /Replace/ }).check();
    await dialog.getByLabel("Apply to all 2 conflicts").check();
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Uploaded 3 items" })).toBeVisible({ timeout: 30_000 });
    expect(await read(`${folder}/a.txt`)).toBe("new-a");
    expect(await read(`${folder}/b.txt`)).toBe("new-b");
  });

  test("AC-43.1 Skip leaves the old file and uploads only the rest", async ({ page }) => {
    await filesInput(page).setInputFiles(batch);
    const dialog = page.getByRole("dialog", { name: "This file already exists" });
    await dialog.getByRole("radio", { name: /Skip/ }).check();
    await dialog.getByLabel("Apply to all 2 conflicts").check();
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Uploaded 1 item" })).toBeVisible({ timeout: 30_000 });
    expect(await keysUnder(`${folder}/`)).toEqual([`${folder}/a.txt`, `${folder}/b.txt`, `${folder}/c.txt`]);
    expect(await read(`${folder}/a.txt`)).toBe("old");
  });
});
