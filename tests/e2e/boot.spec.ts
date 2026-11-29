import { type Page } from "@playwright/test";
import { axeFor } from "./helpers";
import { expect, test } from "./test";

// AC-1.5 (ADR-012): the app never starts, for example because the browser kept a page under a script's address for a year. The
// boot watchdog in theme-init.js says so and offers a reload instead of leaving the page blank.
const ENTRY = /\/assets\/index-e2-[^/]+\.js$/;
const DEPENDENCY = /\/assets\/jsx-runtime-e2-[^/]+\.js$/;

/** What the poisoned cache held: the app's own page, answered 200 under the script's address. */
const poison = (page: Page, address: RegExp) =>
  page.route(address, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: '<!doctype html><html lang="en"><body><div id="root"></div></body></html>' }));

const panel = (page: Page) => page.locator("#coffer-boot");
const welcome = (page: Page) => page.getByRole("button", { name: "Connect a bucket" });
const sheets = (page: Page) => page.evaluate(() => document.adoptedStyleSheets.length);

test.describe("the app does not start", () => {
  // Each engine words the refusal of a page served as a script in its own way.
  test.use({ expectedConsole: /MIME type|module script|Loading (module|failed)/i });

  for (const scheme of ["light", "dark"] as const) {
    test.describe(scheme, () => {
      test.use({ colorScheme: scheme });

      test(`AC-1.5 a poisoned entry shows the message and a Reload button that starts the app, ${scheme}`, async ({ page }) => {
        await poison(page, ENTRY);
        await page.goto("/", { waitUntil: "commit" });
        // Long before the eight seconds: the failed script says enough.
        await expect(page.getByRole("heading", { level: 1, name: "Coffer didn’t start" })).toBeVisible({ timeout: 6_000 });
        await expect(panel(page).getByRole("alert")).toContainText("Part of the app didn’t load");
        await expect(panel(page)).toContainText("Don’t clear cookies or site data");
        await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
        expect((await axeFor(page).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
        const reload = page.getByRole("button", { name: "Reload" });
        expect((await reload.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
        // The style sheet applied under the policy: the button is not the browser's default grey.
        await expect(reload).toHaveCSS("cursor", "pointer");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

        await page.unroute(ENTRY);
        await reload.focus();
        await page.keyboard.press("Enter");
        await expect(welcome(page)).toBeVisible({ timeout: 15_000 });
        await expect(panel(page)).toHaveCount(0);
      });
    });
  }

  test("AC-1.5 a poisoned module the entry needs shows the message too", async ({ page }) => {
    await poison(page, DEPENDENCY);
    await page.goto("/", { waitUntil: "commit" });
    await expect(panel(page)).toBeVisible({ timeout: 15_000 });
  });
});

test("AC-1.5 a healthy load never shows the message", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await expect(welcome(page)).toBeVisible({ timeout: 15_000 });
  const before = await sheets(page);
  await page.clock.runFor(30_000);
  await expect(panel(page)).toHaveCount(0);
  expect(await sheets(page)).toBe(before);
});

test("AC-1.5 an entry that is still on its way after eight seconds shows the message, which goes when the app arrives", async ({ page }) => {
  await page.clock.install();
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(ENTRY, async (route) => {
    await held;
    await route.continue();
  });
  const asked = page.waitForRequest(ENTRY);
  await page.goto("/", { waitUntil: "commit" });
  await asked;
  // The browser asks for the entry before theme-init.js has run; the theme attribute says it has, and its timer is set.
  await expect(page.locator("html")).toHaveAttribute("data-theme", /light|dark/);
  await page.clock.runFor(7_000);
  await expect(panel(page)).toHaveCount(0);
  await page.clock.runFor(2_000);
  await expect(panel(page)).toBeVisible();
  const during = await sheets(page);
  release();
  await expect(welcome(page)).toBeVisible({ timeout: 15_000 });
  await expect(panel(page)).toHaveCount(0);
  expect(await sheets(page)).toBe(during - 1);
});
