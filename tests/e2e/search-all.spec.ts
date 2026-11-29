import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { type Page } from "@playwright/test";
import { expect, expectConsole, test } from "./test";
import { createBucket, createClient } from "../integration/client";
import { admin } from "../integration/config";
import { allowOrigin } from "./fixture";
import { axeViolations, enterApp, enterReadOnlyApp, goToRoute, layoutFor } from "./helpers";

// AC-23.6 to AC-23.15: the pill filters this folder; Enter searches all of the bucket, and a small bucket then answers as the person types.
const s3 = createClient(admin);
test.afterAll(() => { s3.destroy(); });
const PASS = "correct horse battery staple";
const rows = (page: Page) => page.locator('[data-component="FileRow"], [data-component="FileTile"], [data-component="FolderTile"]');
const resultRows = (page: Page) => page.locator('[data-component="BucketSearch"] [data-component="FileRow"]');
/** The pill at the top of the bucket (AC-23.11). */
const topPill = (page: Page, bucket: string) => page.getByRole("searchbox", { name: `Search in ${bucket}`, exact: true });

/** An entry of the open row menu: a menu from 768 px, a bottom sheet's button below. */
const menuEntry = (page: Page, compact: boolean, name: RegExp | string) =>
  compact ? page.getByRole("dialog").getByRole("button", { name }) : page.getByRole("menuitem", { name });

const isFullListing = (url: URL) => url.searchParams.get("list-type") === "2" && url.searchParams.get("max-keys") === "1000" && !url.searchParams.has("delimiter");

/** The full-listing requests made from now on: the prefetch and a bucket search are the only things here that list a page of 1,000 without a delimiter. */
function countScans(page: Page): () => number {
  let scans = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "GET" && isFullListing(url)) scans += 1;
  });
  return () => scans;
}

async function seeded(extra: readonly string[] = []): Promise<string> {
  const bucket = await createBucket(s3, "e2e-search");
  await allowOrigin(s3, bucket);
  for (const key of ["top.txt", "docs/report.pdf", "docs/deep/summary.PDF", "notes/plan.md", ".coffer-trash/20261128T000000Z-abc123/old.pdf", ...extra]) {
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: "x" }));
  }
  return bucket;
}

test("AC-23.7 and AC-23.8 typing reads nothing; after Enter a small bucket answers every key press from memory", async ({ page }) => {
  const bucket = await seeded();
  await enterApp(page, "/files", { bucket, passphrase: PASS });
  await expect(rows(page).filter({ hasText: "top.txt" })).toBeVisible({ timeout: 15_000 });
  const scans = countScans(page);
  const pill = topPill(page, bucket);
  // The bucket has folders, so its size is not known yet: neither focus nor typing lists it.
  await pill.fill("pdf");
  await expect(page.getByText(`Only names at the top of ${bucket} were searched, not the folders inside it.`, { exact: false })).toBeVisible();
  expect(scans()).toBe(0);

  await pill.press("Enter");
  const results = page.locator('[data-component="BucketSearch"]');
  await expect(results.getByRole("status")).toContainText(`Searched all 5 names in ${bucket}.`, { timeout: 15_000 });
  await expect(results.getByRole("status")).toContainText("2 matches");
  await expect(resultRows(page)).toHaveCount(2); // the trash copy is left out
  await expect(resultRows(page).filter({ hasText: "summary.PDF" }).getByRole("link", { name: `In ${bucket}/docs/deep` })).toBeVisible();
  await expect(results.getByText("Updated just now")).toBeVisible();
  // axe crashes Firefox's content process on long pages in CI (D-50); Chromium and WebKit check it.
  expect(await axeViolations(page)).toEqual([]);
  await pill.fill("summ");
  await expect(resultRows(page)).toHaveCount(1);
  expect(scans()).toBe(1);

  // AC-23.13: Refresh reads it again.
  await results.getByRole("button", { name: "Refresh results" }).click();
  await expect.poll(scans).toBe(2);

  // The location opens the folder.
  await resultRows(page).getByRole("link", { name: `In ${bucket}/docs/deep` }).click();
  await expect(rows(page).filter({ hasText: "summary.PDF" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("searchbox", { name: /^Search in deep/ })).toHaveValue("");
});

test("AC-23.15 a bucket counted as small is read when the field takes focus, so typing answers at once", async ({ page }) => {
  // No folders: the first listing counts the whole bucket.
  const bucket = await createBucket(s3, "e2e-search-flat");
  await allowOrigin(s3, bucket);
  for (const key of ["top.txt", "two.txt", "other.md"]) await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: "x" }));
  await enterApp(page, "/files", { bucket, passphrase: PASS });
  await expect(rows(page).filter({ hasText: "other.md" })).toBeVisible({ timeout: 15_000 });
  const scans = countScans(page);
  const pill = topPill(page, bucket);
  await pill.focus();
  await expect.poll(scans, { timeout: 15_000 }).toBe(1);
  await pill.fill("tw");
  await expect(resultRows(page)).toHaveCount(1);
  expect(scans()).toBe(1);
});

test("AC-23.14 a result that is gone from the bucket leaves the list with a notice", async ({ page }, testInfo) => {
  const bucket = await seeded(["docs/gone.txt", "docs/gone-not.txt"]);
  await enterApp(page, "/files", { bucket, passphrase: PASS });
  await expect(rows(page).filter({ hasText: "top.txt" })).toBeVisible({ timeout: 15_000 });
  await topPill(page, bucket).fill("gone");
  await topPill(page, bucket).press("Enter");
  await expect(resultRows(page)).toHaveCount(2);
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: "docs/gone.txt" }));
  // The provider answers 404 for it, which the browser logs.
  expectConsole(/404/);
  const row = resultRows(page).filter({ hasText: "gone.txt" });
  if (layoutFor(testInfo) === "compact") await row.click();
  else await row.dblclick();
  await expect(page.locator('[data-component="Toast"]').filter({ hasText: "gone.txt is no longer in the bucket" })).toBeVisible();
  await expect(resultRows(page)).toHaveCount(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("AC-23.12 a folder that exists only in key names is found, and opens", async ({ page }, testInfo) => {
  const bucket = await seeded(["holiday-2026/beach.jpg"]);
  await enterApp(page, "/files", { bucket, passphrase: PASS });
  await expect(rows(page).filter({ hasText: "top.txt" })).toBeVisible({ timeout: 15_000 });
  const pill = topPill(page, bucket);
  await pill.fill("holiday");
  await pill.press("Enter");
  const folder = resultRows(page).filter({ hasText: "holiday-2026" });
  await expect(folder).toBeVisible({ timeout: 15_000 });
  await expect(resultRows(page)).toHaveCount(1);
  if (layoutFor(testInfo) === "compact") await folder.click();
  else await folder.dblclick();
  await expect(rows(page).filter({ hasText: "beach.jpg" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("searchbox", { name: /^Search in holiday-2026/ })).toHaveValue("");
});

/** The placeholder's width against the room the pill leaves for it: below zero a word is cut. */
const placeholderRoom = (page: Page) =>
  page.getByRole("searchbox").evaluate(async (input: HTMLInputElement) => {
    await document.fonts.ready;
    const style = getComputedStyle(input);
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return -1;
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - context.measureText(input.placeholder).width;
  });

for (const access of ["read and write", "read-only"] as const) {
  test(`AC-23.11 the ${access} placeholder fits the pill, and the Enter hint has its own line that leaves the filter chips free`, async ({ page }) => {
    const bucket = await seeded(["docs/inner.txt"]);
    if (access === "read-only") await enterReadOnlyApp(page, "/files/docs", bucket);
    else {
      await enterApp(page, "/files", { bucket, passphrase: PASS });
      await goToRoute(page, "/files/docs");
    }
    await expect(rows(page).filter({ hasText: "inner.txt" })).toBeVisible({ timeout: 15_000 });
    const pill = page.getByRole("searchbox", { name: "Search in docs" });
    await expect(pill).toBeVisible();
    if (access === "read-only") await expect(page.getByRole("banner").getByText("Read-only")).toBeVisible();
    expect(await placeholderRoom(page)).toBeGreaterThanOrEqual(0);
    const hint = page.getByText(`Press Enter for all of ${bucket}`, { exact: true });
    await expect(hint).toHaveCount(0);
    const chip = page.getByRole("button", { name: "Type", exact: true });
    const before = await chip.boundingBox();
    await pill.focus();
    await expect(hint).toBeVisible();
    // Below the field and above the chips, covering neither; the chips do not move when it appears.
    const [field, line, chips] = [await pill.boundingBox(), await hint.boundingBox(), await chip.boundingBox()];
    expect((line?.y ?? 0) >= (field?.y ?? 0) + (field?.height ?? 0)).toBe(true);
    // With room between the line and the chips: at least 12 px (it was 8 in 0.1.1).
    expect((line?.y ?? 0) + (line?.height ?? 0) + 12).toBeLessThanOrEqual(chips?.y ?? 0);
    expect((line?.x ?? 0) + (line?.width ?? 0)).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
    expect(chips?.y).toBe(before?.y);
    // With the field focused, a chip takes the click.
    await expect(pill).toBeFocused();
    await chip.click();
    await expect(page.getByRole("menu").or(page.getByRole("dialog")).filter({ hasText: "Folder" }).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(hint).toHaveCount(0);
  });
}

test("AC-23.10 result rows have the list's menu, selection and star, and an action there reads the bucket again", async ({ page }, testInfo) => {
  const compact = layoutFor(testInfo) === "compact";
  const bucket = await seeded();
  await enterApp(page, "/files", { bucket, passphrase: PASS });
  await expect(rows(page).filter({ hasText: "top.txt" })).toBeVisible({ timeout: 15_000 });
  const scans = countScans(page);
  const pill = topPill(page, bucket);
  await pill.fill("report");
  await pill.press("Enter");
  const row = resultRows(page).filter({ hasText: "report" });
  await expect(row).toBeVisible({ timeout: 15_000 });

  await row.getByRole("button", { name: "More actions for report.pdf" }).click();
  await menuEntry(page, compact, /Add to starred/).click();
  await expect(row.locator('[data-component="StarMark"]')).toBeVisible();

  if (!compact) {
    await row.click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Open containing folder" })).toBeVisible();
    await page.keyboard.press("Escape");
    await row.click();
    await expect(page.getByRole("toolbar", { name: "Selection actions" })).toContainText("1 selected");
    await page.getByRole("button", { name: "Clear selection" }).click();
  }

  // The rename happens in the result's own folder, not the one on screen, and the results follow it.
  await row.getByRole("button", { name: "More actions for report.pdf" }).click();
  await menuEntry(page, compact, /^Rename/).click();
  await page.getByLabel("Name", { exact: true }).fill("report-final.pdf");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(resultRows(page).filter({ hasText: "report-final.pdf" })).toBeVisible({ timeout: 15_000 });
  await expect(resultRows(page).getByRole("link", { name: `In ${bucket}/docs` })).toBeVisible();
  expect(scans()).toBeGreaterThan(1);
});

test("AC-23.10 closing a viewer opened from results returns to them at the same scroll position", async ({ page }, testInfo) => {
  const many = Array.from({ length: 40 }, (_, index) => `many/match-${index.toString().padStart(2, "0")}.txt`);
  const bucket = await seeded(many);
  await enterApp(page, "/files", { bucket, passphrase: PASS });
  await expect(rows(page).filter({ hasText: "top.txt" })).toBeVisible({ timeout: 15_000 });
  const pill = topPill(page, bucket);
  await pill.fill("match-");
  await pill.press("Enter");
  await expect(resultRows(page).first()).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => { window.scrollTo(0, 600); });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(600);
  // A row in the middle of the screen, so opening it scrolls nothing by itself.
  const middle = (page.viewportSize()?.height ?? 800) / 2;
  const name = await resultRows(page).evaluateAll((found, y) => found.find((element) => element.getBoundingClientRect().top >= y)?.querySelector("[title]")?.textContent ?? "", middle);
  const row = resultRows(page).filter({ hasText: name });
  if (layoutFor(testInfo) === "compact") await row.click();
  else await row.dblclick();
  await expect(page.getByRole("dialog", { name: `Preview of ${name}` })).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator('[data-component="BucketSearch"]')).toBeVisible();
  await expect(row).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(600);
  // The opening click selected the row on a desktop, and the selection bar stands where the search pill was.
  if (layoutFor(testInfo) !== "compact") await page.getByRole("button", { name: "Clear selection" }).click();
  await expect(pill).toHaveValue("match-");
});

test("AC-23.6 with hidden files on, a search includes the trash and offers no second trashing there", async ({ page }, testInfo) => {
  const compact = layoutFor(testInfo) === "compact";
  const bucket = await seeded();
  await enterApp(page, "/files", { bucket, passphrase: PASS });
  await expect(rows(page).filter({ hasText: "top.txt" })).toBeVisible({ timeout: 15_000 });
  await goToRoute(page, "/settings/behavior");
  await page.getByRole("switch", { name: /hidden files/i }).or(page.getByRole("checkbox", { name: /hidden files/i })).click();
  await goToRoute(page, "/files");
  await expect(rows(page).filter({ hasText: "top.txt" })).toBeVisible({ timeout: 15_000 });
  await topPill(page, bucket).fill("old");
  await topPill(page, bucket).press("Enter");
  const row = resultRows(page).filter({ hasText: "old.pdf" });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.getByRole("button", { name: "More actions for old.pdf" }).click();
  await expect(menuEntry(page, compact, "Open containing folder")).toBeVisible();
  await expect(menuEntry(page, compact, /Move to trash/)).toHaveCount(0);
});
