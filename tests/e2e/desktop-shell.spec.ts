import { PutObjectCommand } from "@aws-sdk/client-s3";
import { type Page } from "@playwright/test";
import { expect, test } from "./test";
import { createClient } from "../integration/client";
import { admin } from "../integration/config";
import { BIG_BUCKET, E2E_BUCKET } from "./fixture";
import { enterApp, goToRoute } from "./helpers";
import { scratchPrefix } from "./scratch";

// M11, design screens.md: from 1024 px New sits at the top of the sidebar, Files has an ⓘ toggle for Details,
// and the connection switcher offers Lock once a connection is saved.
const s3 = createClient(admin);
test.afterAll(() => { s3.destroy(); });
const PASS = "correct horse battery staple";
const rows = (page: Page) => page.locator('[data-component="FileRow"], [data-component="FileTile"]');

test.beforeEach(({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 1024, "the sidebar exists from 1024 px");
});

test("M11 New is at the top of the sidebar on Files, and ⓘ toggles Details for the selected file", async ({ page }) => {
  const folder = scratchPrefix("e2e-shell");
  await s3.send(new PutObjectCommand({ Bucket: E2E_BUCKET, Key: `${folder}/a.txt`, Body: "x" }));
  await enterApp(page, "/files");
  await goToRoute(page, `/files/${folder}`);
  await expect(rows(page).filter({ hasText: "a.txt" })).toBeVisible({ timeout: 15_000 });
  const sidebar = page.locator('[data-component="Sidebar"]');
  await expect(sidebar.getByRole("button", { name: "New", exact: true })).toBeVisible();
  // It is above the destinations.
  const newBox = await sidebar.getByRole("button", { name: "New", exact: true }).boundingBox();
  const homeBox = await sidebar.getByRole("link", { name: "Home" }).boundingBox();
  expect(newBox && homeBox ? newBox.y < homeBox.y : false).toBe(true);
  // Collapsed, it is an icon with the same name.
  await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(sidebar.getByRole("button", { name: "New", exact: true })).toBeVisible();
  await sidebar.getByRole("button", { name: "Expand sidebar" }).click();

  const info = page.getByRole("button", { name: "Details", exact: true });
  await expect(info).toBeDisabled();
  await rows(page).filter({ hasText: "a.txt" }).click();
  await expect(info).toBeEnabled();
  await info.click();
  await expect(info).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("complementary", { name: "Details" })).toBeVisible();
  await info.click();
  await expect(page.getByRole("complementary", { name: "Details" })).toHaveCount(0);

  // Elsewhere it stays in place, switched off (AC-22.10).
  await goToRoute(page, "/trash");
  await expect(sidebar.getByRole("button", { name: "New", exact: true })).toBeDisabled();
});

test("M11 the switcher offers Lock for a saved connection", async ({ page }) => {
  await enterApp(page, "/files", { passphrase: PASS });
  await page.locator('[data-component="Sidebar"]').getByRole("button", { name: /^Switch connection:/ }).click();
  await expect(page.getByRole("button", { name: "Lock", exact: true }).or(page.getByRole("menuitem", { name: "Lock" })).first()).toBeVisible();
});

test("M11 the Type menu opens at its chip, inside the content, and an active chip has an × that clears it", async ({ page }) => {
  await enterApp(page, "/files");
  await page.evaluate(() => { window.location.hash = "#/files/preview"; });
  await expect(rows(page).filter({ hasText: "sample.png" })).toBeVisible({ timeout: 20_000 });
  const chip = page.getByRole("button", { name: "Type", exact: true });
  await chip.click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const chipBox = await chip.boundingBox();
  const menuBox = await menu.boundingBox();
  const sidebarBox = await page.locator('[data-component="Sidebar"]').boundingBox();
  expect(chipBox && menuBox ? Math.abs(menuBox.x - chipBox.x) < 2 : false).toBe(true);
  expect(menuBox && sidebarBox ? menuBox.x >= sidebarBox.x + sidebarBox.width : false).toBe(true);
  await menu.getByRole("menuitemradio").or(menu.getByRole("menuitem")).filter({ hasText: /^Images?$/ }).first().click();
  const active = page.getByRole("button", { name: /^Type: / });
  await expect(active).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Clear Type filter" }).click();
  await expect(page.getByRole("button", { name: "Type", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("button", { name: "Clear Type filter" })).toHaveCount(0);
});

test("NFR-6 the sidebar stays in view while the list scrolls, and the scroll survives a view switch and the viewer", async ({ page }) => {
  await enterApp(page, "/files", { bucket: BIG_BUCKET });
  await expect(rows(page).first()).toBeVisible({ timeout: 20_000 });
  await page.mouse.move(700, 500);
  await page.mouse.wheel(0, 4000);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(3000);
  const sidebar = page.locator('[data-component="Sidebar"]');
  for (const target of [sidebar.getByRole("link", { name: "Home" }), sidebar.getByRole("button", { name: /^Switch connection:/ })]) {
    const box = await target.boundingBox();
    expect(box !== null && box.y >= 0 && box.y + box.height <= (page.viewportSize()?.height ?? 0)).toBe(true);
  }
  let at = await page.evaluate(() => window.scrollY);
  const near = async () => Math.abs((await page.evaluate(() => window.scrollY)) - at);

  // Clicked without scrolling to the toggle (Playwright's click would scroll the page up to it first).
  await page.getByRole("button", { name: "Grid layout" }).dispatchEvent("click");
  await expect(page.getByRole("button", { name: "Grid layout" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "List layout" }).dispatchEvent("click");
  await expect.poll(near).toBeLessThan(50);

  // A row in the middle of the screen: one at an edge is scrolled into full view when it takes focus back.
  const candidates = page.locator('[data-component="FileRow"]').filter({ hasText: /f-[0-9]{5}\.txt/ });
  let pick = 0;
  for (let n = 0; n < (await candidates.count()); n += 1) {
    const box = await candidates.nth(n).boundingBox();
    if (box && box.y > 300 && box.y < 500) { pick = n; break; }
  }
  const target = candidates.nth(pick);
  await target.focus();
  // Focusing the row may scroll it into view; that is the position the viewer must give back.
  at = await page.evaluate(() => window.scrollY);
  await page.keyboard.press("Enter");

  await expect(page.locator('dialog[data-component="Preview"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator('dialog[data-component="Preview"]')).toHaveCount(0);
  await expect.poll(near).toBeLessThan(50);
});

test("NFR-6 the sidebar destinations stay in place from page to page, with New on or off", async ({ page }) => {
  await enterApp(page, "/files");
  const home = page.locator('[data-component="Sidebar"]').getByRole("link", { name: "Home" });
  await expect(page.locator('[data-component="Sidebar"]').getByRole("button", { name: "New", exact: true })).toBeVisible({ timeout: 15_000 });
  const onFiles = (await home.boundingBox())?.y;
  for (const route of ["/settings", "/trash", "/"]) {
    await goToRoute(page, route);
    await expect(page.locator("main h1").first()).toBeVisible();
    await expect.poll(async () => (await home.boundingBox())?.y, route).toBe(onFiles);
  }
});
