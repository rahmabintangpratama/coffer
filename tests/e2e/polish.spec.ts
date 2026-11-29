import { ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { type Page } from "@playwright/test";
import { expect, test } from "./test";
import { createBucket, createClient } from "../integration/client";
import { admin } from "../integration/config";
import { allowOrigin } from "./fixture";
import { axeViolations, enterApp, goToRoute, layoutFor } from "./helpers";

// M13, the 0.1.1 polish: the navigation top, quieter pages, Recent, loading states and Change passphrase.
const s3 = createClient(admin);
test.afterAll(() => { s3.destroy(); });
const PASS = "correct horse battery staple";
const NEW = "a different, longer passphrase";
const serious = (violations: Awaited<ReturnType<typeof axeViolations>>) => violations.filter((v) => v.impact === "serious" || v.impact === "critical");
const rows = (page: Page) => page.locator('[data-component="FileRow"], [data-component="FileTile"]');

async function bucketWith(keys: readonly string[]): Promise<string> {
  const bucket = await createBucket(s3, "e2e-polish");
  await allowOrigin(s3, bucket);
  for (const key of keys) await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: "x" }));
  return bucket;
}

test("AC-22.2, AC-22.8 and AC-22.10 the navigation top and the current item look the same on every page", async ({ page }, testInfo) => {
  const layout = layoutFor(testInfo);
  const bucket = await bucketWith(["a.txt"]);
  await enterApp(page, "/", { bucket });
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  if (layout === "compact") {
    await expect(page.getByRole("banner")).toContainText("Coffer");
    await expect(page.getByRole("button", { name: "New" })).toHaveCount(0);
  }
  const top = new Map<string, string>();
  for (const [route, creates] of [["/", true], ["/files", true], ["/starred", false], ["/trash", false], ["/storage", false], ["/settings/about", false]] as const) {
    await goToRoute(page, route);
    await expect(page.locator("main h1").first()).toBeVisible({ timeout: 15_000 });
    const current = page.locator('a[aria-current="page"]:visible').first();
    if (route !== "/settings/about" && !(layout === "compact" && ["/trash", "/storage"].includes(route))) {
      // A highlighted row or tile: the link itself is painted, not a halo behind its icon.
      expect(await current.evaluate((link) => getComputedStyle(link).backgroundColor), route).not.toBe("rgba(0, 0, 0, 0)");
    }
    if (layout === "compact") continue;
    await expect(page.getByRole("banner").getByText("Coffer", { exact: true })).toHaveCount(0);
    const button = nav.getByRole("button", { name: "New" });
    await expect(button, route).toBeEnabled({ enabled: creates, timeout: 15_000 });
    const mark = await nav.locator('[data-component="NavBrand"] [data-component="CofferMark"]').boundingBox();
    const place = await button.boundingBox();
    top.set(route, JSON.stringify([mark?.x, mark?.y, place?.x, place?.y, place?.width, place?.height]));
  }
  if (layout !== "compact") expect(new Set(top.values()).size, JSON.stringify([...top])).toBe(1);
});

test("AC-22.10 New on Home creates a folder at the top of the bucket", async ({ page }, testInfo) => {
  test.skip(layoutFor(testInfo) === "compact", "a phone has New on Files");
  const bucket = await bucketWith(["a.txt"]);
  await enterApp(page, "/", { bucket });
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "New" }).click();
  await page.getByRole("menuitem", { name: "New folder" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("made-on-home");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await expect.poll(async () => ((await s3.send(new ListObjectsV2Command({ Bucket: bucket }))).Contents ?? []).map((object) => object.Key)).toContain("made-on-home/");
});

test("AC-81.2 to AC-81.6 Home shows five recent files, the page shows all, and a cleared list comes back with Undo", async ({ page }) => {
  const names = Array.from({ length: 6 }, (_, index) => `r${(index + 1).toString()}.txt`);
  const bucket = await bucketWith(names);
  await enterApp(page, "/files", { bucket });
  await expect(rows(page).filter({ hasText: "r6.txt" })).toBeVisible({ timeout: 15_000 });
  for (const name of names) {
    await page.evaluate((key) => { window.location.hash = `#/files?preview=${key}`; }, name);
    await expect(page.getByRole("dialog", { name: `Preview of ${name}` })).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await goToRoute(page, "/");
  const recent = page.getByRole("list", { name: "Recent files" });
  await expect(recent.getByRole("link")).toHaveCount(5);
  await page.getByRole("link", { name: "Show all" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Recent files" })).toBeVisible();
  await expect(recent.getByRole("link")).toHaveCount(6);
  expect(serious(await axeViolations(page))).toEqual([]);
  await page.getByRole("button", { name: /^Remove .*r6\.txt.* from recent files$/ }).click();
  await expect(recent.getByRole("link")).toHaveCount(5);
  await page.getByRole("button", { name: "Clear recent" }).click();
  await expect(page.getByRole("heading", { name: "No recent files" })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(recent.getByRole("link")).toHaveCount(5);
});

test("AC-22.11 a page whose code is slow shows that it is loading", async ({ page }) => {
  const bucket = await bucketWith(["a.txt"]);
  await enterApp(page, "/files", { bucket });
  await expect(rows(page).filter({ hasText: "a.txt" })).toBeVisible({ timeout: 15_000 });
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  // Everything asked for from now on waits: the Storage page's code and copy.
  await page.route("**/assets/*.js", async (route) => { await held; await route.continue(); });
  await goToRoute(page, "/storage");
  await expect(page.getByRole("main").getByRole("status", { name: "Loading" })).toBeVisible();
  release();
  await expect(page.getByRole("heading", { level: 1, name: "Storage" })).toBeVisible({ timeout: 15_000 });
});

test("AC-101.3 to AC-101.5 the passphrase changes, the other tab locks, and only the new one opens", async ({ browser }) => {
  const context = await browser.newContext();
  const first = await context.newPage();
  await enterApp(first, "/files", { passphrase: PASS });
  const second = await context.newPage();
  await second.goto("/");
  await second.getByLabel("Passphrase").fill(PASS);
  await second.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(second.getByRole("navigation", { name: "Main navigation" })).toBeVisible({ timeout: 15_000 });

  await goToRoute(first, "/settings/security");
  await first.getByRole("button", { name: "Change passphrase" }).click();
  const dialog = first.getByRole("dialog", { name: "Change passphrase" });
  expect(serious(await axeViolations(first))).toEqual([]);
  await dialog.getByLabel("Current passphrase").fill("not the right one at all");
  await dialog.getByLabel("New passphrase", { exact: true }).fill(NEW);
  await dialog.getByLabel("Repeat new passphrase").fill(NEW);
  await dialog.getByRole("button", { name: "Change it" }).click();
  await expect(dialog.getByText("That isn’t your current passphrase.")).toBeVisible({ timeout: 15_000 });
  await expect(second.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
  await dialog.getByLabel("Current passphrase").fill(PASS);
  await dialog.getByRole("button", { name: "Change it" }).click();
  await expect(dialog).toHaveCount(0, { timeout: 15_000 });
  await expect(first.locator('[data-component="Toast"]').filter({ hasText: "Passphrase changed" })).toBeVisible();
  await expect(second.getByRole("heading", { level: 1, name: "Coffer is locked" })).toBeVisible({ timeout: 5_000 });

  await second.getByLabel("Passphrase").fill(PASS);
  await second.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(second.getByText("That passphrase doesn’t match.")).toBeVisible({ timeout: 15_000 });
  await second.getByLabel("Passphrase").fill(NEW);
  await second.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(second.getByRole("navigation", { name: "Main navigation" })).toBeVisible({ timeout: 15_000 });
  await context.close();
});
