import { PutObjectCommand } from "@aws-sdk/client-s3";
import { deflateSync } from "node:zlib";
import { type Page } from "@playwright/test";
import { expect, test } from "./test";
import { createClient } from "../integration/client";
import { admin } from "../integration/config";
import { E2E_BUCKET } from "./fixture";
import { enterApp, goToRoute, fillFileName } from "./helpers";
import { scratchPrefix } from "./scratch";

// FR-50, FR-51, FR-53: the viewer keeps the file and its controls inside the space it has.
const s3 = createClient(admin);
test.afterAll(() => { s3.destroy(); });
const dialog = (page: Page) => page.locator('dialog[data-component="Preview"]');

/** A solid PNG of the given size. */
function png(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (data: Buffer) => { let c = 0xffffffff; for (const byte of data) c = (crcTable[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const length = Buffer.alloc(4); length.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, "ascii"), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([length, body, sum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x80);
  for (let y = 0; y < height; y += 1) rows[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** A one-page A4 landscape PDF, 842 by 595 points. */
const CONTENT = "0 0 1 rg 20 20 802 555 re f";
function landscapePdf(): Buffer {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Contents 4 0 R >>", `<< /Length ${String(CONTENT.length)} >>\nstream\n${CONTENT}\nendstream`];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => { offsets.push(out.length); out += `${String(index + 1)} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const inside = (inner: { x: number; y: number; width: number; height: number } | null, outer: { x: number; y: number; width: number; height: number } | null) =>
  inner !== null && outer !== null && inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1;

// QA saw both in a window about 1050 px wide; with the browser's own frame the page was under 1024 px.
test.use({ viewport: { width: 980, height: 640 } });

let folder = "";
test.beforeEach(async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 768, "Details opens as a sheet over the viewer below 768 px");
  folder = scratchPrefix("e2e-view");
  await s3.send(new PutObjectCommand({ Bucket: E2E_BUCKET, Key: `${folder}/a-wide.png`, Body: png(4000, 3000), ContentType: "image/png" }));
  await s3.send(new PutObjectCommand({ Bucket: E2E_BUCKET, Key: `${folder}/b-landscape.pdf`, Body: landscapePdf(), ContentType: "application/pdf" }));
  await s3.send(new PutObjectCommand({ Bucket: E2E_BUCKET, Key: `${folder}/c.txt`, Body: "c" }));
  await enterApp(page, "/files");
  await goToRoute(page, `/files/${folder}`);
});

const open = async (page: Page, name: string) => {
  const row = page.locator('[data-component="FileRow"], [data-component="FileTile"]').filter({ hasText: name }).first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
};

test("AC-50.6 with Details open the image fits the space left, and Previous and Next stay in it", async ({ page }) => {
  await open(page, "a-wide.png");
  await dialog(page).getByRole("button", { name: "Details", exact: true }).click();
  const panel = page.locator('[data-component="DetailsPanel"]').filter({ visible: true });
  await expect(panel).toBeVisible();
  const image = dialog(page).getByRole("img");
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const stage = await page.locator('[data-component="PreviewMedia"]').boundingBox();
  await expect.poll(async () => inside(await image.boundingBox(), stage)).toBe(true);
  const next = dialog(page).getByRole("button", { name: "Next file", exact: true });
  await expect(next).toBeVisible();
  const [nextBox, panelBox] = [await next.boundingBox(), await panel.boundingBox()];
  expect(nextBox && panelBox ? nextBox.x + nextBox.width <= panelBox.x : false).toBe(true);
});

test("AC-53.3 a landscape PDF page fits the viewer whole", async ({ page }) => {
  await open(page, "b-landscape.pdf");
  const canvas = dialog(page).locator("canvas").first();
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  await expect(dialog(page).getByText(/^Page 1 of 1$/)).toBeVisible({ timeout: 20_000 });
  const stage = await page.locator('[data-component="PreviewMedia"]').boundingBox();
  await expect.poll(async () => inside(await canvas.boundingBox(), stage)).toBe(true);
  // Fit to width is there for text, and gives the page back to the width.
  await dialog(page).getByRole("button", { name: "Fit to width" }).click();
  await expect.poll(async () => (await canvas.boundingBox())?.width ?? 0).toBeGreaterThan((stage?.width ?? 0) - 40);
  await dialog(page).getByRole("button", { name: "Fit whole page" }).click();
  await expect.poll(async () => inside(await canvas.boundingBox(), stage)).toBe(true);
});

test("AC-80.5 starring in the viewer says so in the viewer", async ({ page }) => {
  await open(page, "c.txt");
  await dialog(page).getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add to starred" }).click();
  await expect(dialog(page).locator('[data-component="Toast"]').filter({ hasText: "Added 1 item to starred" })).toBeVisible();
});

test("AC-50.7 the viewer's More menu renames, moves and trashes; after a trash it shows the next file", async ({ page }) => {
  const menu = async (item: string) => {
    await dialog(page).getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByRole("menuitem", { name: item, exact: true }).click();
  };
  await open(page, "b-landscape.pdf");
  await menu("Move to trash");
  const confirm = page.getByRole("dialog", { name: /trash/i });
  if (await confirm.isVisible().catch(() => false)) await confirm.getByRole("button", { name: /Move to trash/ }).click();
  await expect(dialog(page).getByRole("heading", { level: 1 })).toHaveText("c.txt", { timeout: 20_000 });

  await menu("Rename");
  const rename = page.getByRole("dialog", { name: "Rename" });
  await fillFileName(rename, "d.txt");
  await rename.getByRole("button", { name: "Rename" }).click();
  await expect(page.locator('[data-component="Toast"]').filter({ hasText: "Renamed to d.txt" })).toBeVisible({ timeout: 20_000 });

  await expect(dialog(page)).toBeVisible();
  await menu("Move");
  await expect(page.getByRole("dialog", { name: /^Move/ })).toBeVisible();
  await page.keyboard.press("Escape");
});
