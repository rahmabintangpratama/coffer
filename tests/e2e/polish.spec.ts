import { ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { type Page } from "@playwright/test";
import { expect, test } from "./test";
import { createBucket, createClient } from "../integration/client";
import { admin } from "../integration/config";
import { allowOrigin } from "./fixture";
import { axeViolations, enterApp, fillCustomForm, goToRoute, layoutFor, tabKey } from "./helpers";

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

test("AC-22.2, AC-22.8 and AC-22.10 the navigation top and destinations stay put, and New shows only where it creates", async ({ page }, testInfo) => {
  const layout = layoutFor(testInfo);
  const bucket = await bucketWith(["a.txt"]);
  await enterApp(page, "/", { bucket });
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  if (layout === "compact") await expect(page.getByRole("banner")).toContainText("Coffer");
  const top = new Map<string, string>();
  for (const [route, creates] of [["/", true], ["/files", true], ["/starred", false], ["/recent", false], ["/trash", false], ["/storage", false], ["/settings/about", false]] as const) {
    await goToRoute(page, route);
    await expect(page.locator("main h1").first()).toBeVisible({ timeout: 15_000 });
    if (["/", "/files", "/starred"].includes(route)) {
      // A highlighted row or tile: the link itself is painted, not a halo behind its icon.
      const current = page.locator('a[aria-current="page"]:visible').first();
      expect(await current.evaluate((link) => getComputedStyle(link).backgroundColor), route).not.toBe("rgba(0, 0, 0, 0)");
    }
    if (layout === "compact") continue;
    await expect(page.getByRole("banner").getByText("Coffer", { exact: true })).toHaveCount(0);
    // Drawn where it creates, and not at all elsewhere: no switched-off button.
    await expect(nav.getByRole("button", { name: "New" }), route).toHaveCount(creates ? 1 : 0, { timeout: 15_000 });
    const mark = await nav.locator('[data-component="NavBrand"] [data-component="CofferMark"]').boundingBox();
    const home = await nav.getByRole("link", { name: "Home" }).boundingBox();
    top.set(route, JSON.stringify([mark?.x, mark?.y, home?.x, home?.y]));
  }
  if (layout !== "compact") expect(new Set(top.values()).size, JSON.stringify([...top])).toBe(1);
});

test("AC-22.8 on a phone More is highlighted on the pages it leads to", async ({ page }, testInfo) => {
  test.skip(layoutFor(testInfo) !== "compact", "the bottom navigation exists below 768 px");
  const bucket = await bucketWith(["a.txt"]);
  await enterApp(page, "/", { bucket });
  const more = page.getByRole("button", { name: "More", exact: true });
  const painted = () => more.evaluate((button) => getComputedStyle(button).backgroundColor !== "rgba(0, 0, 0, 0)");
  for (const [route, current] of [["/trash", true], ["/storage", true], ["/settings/about", true], ["/", false], ["/files", false]] as const) {
    await goToRoute(page, route);
    await expect(page.locator("main h1").first()).toBeAttached({ timeout: 15_000 });
    // Off the button, so a hover does not paint it.
    await page.mouse.move(0, 0);
    await expect.poll(painted, route).toBe(current);
    if (current) await expect(more).toHaveAttribute("aria-current", "true");
    else await expect(more).not.toHaveAttribute("aria-current", /./);
  }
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
  await second.getByLabel("Passphrase", { exact: true }).fill(PASS);
  await second.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(second.getByRole("navigation", { name: "Main navigation" })).toBeVisible({ timeout: 15_000 });

  await goToRoute(first, "/settings/security");
  await first.getByRole("button", { name: "Change passphrase" }).click();
  const dialog = first.getByRole("dialog", { name: "Change passphrase" });
  expect(serious(await axeViolations(first))).toEqual([]);
  await dialog.getByLabel("Current passphrase", { exact: true }).fill("not the right one at all");
  await dialog.getByLabel("New passphrase", { exact: true }).fill(NEW);
  await dialog.getByLabel("Repeat new passphrase", { exact: true }).fill(NEW);
  await dialog.getByRole("button", { name: "Change it" }).click();
  await expect(dialog.getByText("That isn’t your current passphrase.")).toBeVisible({ timeout: 15_000 });
  await expect(second.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
  await dialog.getByLabel("Current passphrase", { exact: true }).fill(PASS);
  await dialog.getByRole("button", { name: "Change it" }).click();
  await expect(dialog).toHaveCount(0, { timeout: 15_000 });
  await expect(first.locator('[data-component="Toast"]').filter({ hasText: "Passphrase changed" })).toBeVisible();
  await expect(second.getByRole("heading", { level: 1, name: "Coffer is locked" })).toBeVisible({ timeout: 5_000 });

  await second.getByLabel("Passphrase", { exact: true }).fill(PASS);
  await second.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(second.getByText("That passphrase doesn’t match.")).toBeVisible({ timeout: 15_000 });
  await second.getByLabel("Passphrase", { exact: true }).fill(NEW);
  await second.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(second.getByRole("navigation", { name: "Main navigation" })).toBeVisible({ timeout: 15_000 });
  await context.close();
});

test("AC-11.4 removing a connection locks the other tab, which cannot open it again", async ({ browser }) => {
  const other = await bucketWith(["b.txt"]);
  const context = await browser.newContext();
  const first = await context.newPage();
  await enterApp(first, "/files", { passphrase: PASS });
  await goToRoute(first, "/settings/connections");
  await first.getByRole("button", { name: "Add connection" }).click();
  await first.getByRole("button", { name: "Other S3-compatible service" }).click();
  await fillCustomForm(first, { bucket: other });
  await first.getByRole("button", { name: "Open bucket" }).click({ timeout: 30_000 });
  await first.getByRole("button", { name: /^Save/ }).click();
  await expect(first.getByRole("navigation", { name: "Main navigation" })).toBeVisible({ timeout: 15_000 });
  const second = await context.newPage();
  await second.goto(first.url());
  await second.getByLabel("Passphrase", { exact: true }).fill(PASS);
  await second.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(second.getByRole("navigation", { name: "Main navigation" })).toBeVisible({ timeout: 15_000 });

  await goToRoute(first, "/settings/connections");
  await first.getByRole("button", { name: new RegExp(`^Remove: ${other}`) }).click();
  await first.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
  await expect(second.getByRole("heading", { level: 1, name: "Coffer is locked" })).toBeVisible({ timeout: 10_000 });
  await second.getByLabel("Passphrase", { exact: true }).fill(PASS);
  await second.getByRole("button", { name: "Unlock", exact: true }).click();
  await goToRoute(second, "/settings/connections");
  await expect(second.getByRole("list", { name: /connections/i }).getByRole("listitem")).toHaveCount(1);
  await context.close();
});

for (const which of ["another", "the open"] as const) {
  test(`AC-101.8 and AC-101.11 ${which} connection the passphrase cannot open is named, and removing it lets the change through`, async ({ page }) => {
    // Up to six derivations of 600,000 iterations (save, change, unlock, change again).
    test.setTimeout(90_000);
    const other = await bucketWith(["b.txt"]);
    await enterApp(page, "/files", { passphrase: PASS });
    await goToRoute(page, "/settings/connections");
    await page.getByRole("button", { name: "Add connection" }).click();
    await page.getByRole("button", { name: "Other S3-compatible service" }).click();
    await fillCustomForm(page, { bucket: other });
    await page.getByRole("button", { name: "Open bucket" }).click({ timeout: 30_000 });
    // The vault is open, so saving asks for nothing.
    await page.getByRole("button", { name: /^Save/ }).click();
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible({ timeout: 15_000 });
    // One stored record is pointed elsewhere, so its sealed keys no longer open (D-49). The connection just added is the
    // open one and is named after its bucket.
    const broken = await page.evaluate(
      ({ added, open }) =>
        new Promise<string>((resolve, reject) => {
          const request = indexedDB.open("coffer");
          request.onsuccess = () => {
            const transaction = request.result.transaction("connections", "readwrite");
            const store = transaction.objectStore("connections");
            const all = store.getAll();
            all.onsuccess = () => {
              const record = (all.result as { name: string; region: string }[]).find((entry) => (entry.name === added) === open);
              if (!record) { reject(new Error("no record")); return; }
              store.put({ ...record, region: "eu-west-9" });
              transaction.oncomplete = () => { resolve(record.name); };
            };
          };
          request.onerror = () => { reject(new Error("cannot open")); };
        }),
      { added: other, open: which === "the open" },
    );
    await goToRoute(page, "/settings/security");
    await page.getByRole("button", { name: "Change passphrase" }).click();
    const dialog = page.getByRole("dialog", { name: "Change passphrase" });
    const fillForm = async () => {
      await dialog.getByLabel("Current passphrase", { exact: true }).fill(PASS);
      await dialog.getByLabel("New passphrase", { exact: true }).fill(NEW);
      await dialog.getByLabel("Repeat new passphrase", { exact: true }).fill(NEW);
    };
    await fillForm();
    await dialog.getByRole("button", { name: "Change it" }).click();
    await expect(dialog.getByRole("alert")).toContainText(broken, { timeout: 15_000 });
    expect(serious(await axeViolations(page))).toEqual([]);
    await dialog.getByRole("button", { name: "Remove this connection" }).click();
    // Nothing goes before the confirmation (AC-102.5).
    await expect(dialog.getByText("Its saved keys")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    expect(serious(await axeViolations(page))).toEqual([]);
    // Notes any form that is added to the page from here on, however briefly.
    await page.evaluate(() => {
      const page_ = window as unknown as { __formDrawn: boolean };
      page_.__formDrawn = false;
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) if (node instanceof Element && (node.matches('[data-component="ChangePassphrase"]') || node.querySelector('[data-component="ChangePassphrase"]'))) page_.__formDrawn = true;
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    await dialog.getByRole("button", { name: "Remove", exact: true }).click();
    if (which === "the open") {
      // The session ends with the open connection: straight to Unlock, without the form in between (AC-101.11).
      await expect(page.getByRole("heading", { level: 1, name: /Unlock your connections|Coffer is locked/ })).toBeVisible({ timeout: 15_000 });
      expect(await page.evaluate(() => (window as unknown as { __formDrawn: boolean }).__formDrawn)).toBe(false);
      await page.getByLabel("Passphrase", { exact: true }).fill(PASS);
      await page.getByRole("button", { name: "Unlock", exact: true }).click();
      await goToRoute(page, "/settings/security");
      await page.getByRole("button", { name: "Change passphrase" }).click();
      await fillForm();
    } else {
      await expect(dialog.getByRole("status")).toContainText(broken, { timeout: 15_000 });
    }
    await dialog.getByRole("button", { name: "Change it" }).click();
    await expect(page.locator('[data-component="Toast"]').filter({ hasText: "Passphrase changed" })).toBeVisible({ timeout: 15_000 });
  });
}

test("AC-9.9 the Unlock field shows and hides the passphrase with a full-size button, and hides it on a lock and a hidden page", async ({ page }, testInfo) => {
  await enterApp(page, "/files", { passphrase: PASS });
  await goToRoute(page, "/settings/security");
  await page.getByRole("button", { name: "Lock now" }).click();
  await page.getByRole("dialog", { name: "Lock Coffer now?" }).getByRole("button", { name: "Lock now" }).click();
  const field = page.getByLabel("Passphrase", { exact: true });
  await field.fill(PASS);
  const show = page.getByRole("button", { name: "Show passphrase" });
  await expect(show).toHaveAttribute("aria-pressed", "false");
  const box = await show.boundingBox();
  // At least 44 px on a phone; from 768 px it fills the 40 px field inside its 1 px border.
  const least = layoutFor(testInfo) === "compact" ? 44 : 38;
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(least);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(least);
  await field.focus();
  await page.keyboard.press(tabKey(page));
  await expect(show).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(field).toHaveAttribute("type", "text");
  await expect(show).toHaveAttribute("aria-pressed", "true");
  expect(serious(await axeViolations(page))).toEqual([]);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(field).toHaveAttribute("type", "password");
  await expect(field).toHaveValue(PASS);
  expect(page.url()).not.toContain("horse");
});

test("AC-101.9 and AC-101.10 a lock from another tab during a change leaves the old passphrase and says so", async ({ browser }) => {
  const context = await browser.newContext();
  const first = await context.newPage();
  await enterApp(first, "/files", { passphrase: PASS });
  const second = await context.newPage();
  await second.goto("/");
  await second.getByLabel("Passphrase", { exact: true }).fill(PASS);
  await second.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(second.getByRole("navigation", { name: "Main navigation" })).toBeVisible({ timeout: 15_000 });
  await goToRoute(second, "/settings/security");
  await second.getByRole("button", { name: "Lock now" }).click();

  await goToRoute(first, "/settings/security");
  await first.getByRole("button", { name: "Change passphrase" }).click();
  const dialog = first.getByRole("dialog", { name: "Change passphrase" });
  await dialog.getByLabel("Current passphrase", { exact: true }).fill(PASS);
  await dialog.getByLabel("New passphrase", { exact: true }).fill(NEW);
  await dialog.getByLabel("Repeat new passphrase", { exact: true }).fill(NEW);
  // Key derivation is held back here, so the lock surely lands before the swap.
  await first.evaluate(() => {
    const derive = crypto.subtle.deriveKey.bind(crypto.subtle);
    crypto.subtle.deriveKey = (async (...args: Parameters<typeof derive>) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return derive(...args);
    }) as typeof derive;
  });
  await dialog.getByRole("button", { name: "Change it" }).click();
  await second.getByRole("dialog", { name: "Lock Coffer now?" }).getByRole("button", { name: "Lock now" }).click();
  await expect(first.getByRole("heading", { level: 1, name: "Coffer is locked" })).toBeVisible({ timeout: 10_000 });
  await expect(first.getByText("Your passphrase was not changed.")).toBeVisible({ timeout: 10_000 });
  expect(serious(await axeViolations(first))).toEqual([]);
  await first.getByLabel("Passphrase", { exact: true }).fill(PASS);
  await first.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(first.getByRole("navigation", { name: "Main navigation" })).toBeVisible({ timeout: 20_000 });
  await context.close();
});
