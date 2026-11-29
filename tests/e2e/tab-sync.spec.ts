import { type Browser, type Page, type Route } from "@playwright/test";
import { axeFor, enterApp, goToRoute } from "./helpers";
import { expect, test } from "./test";

// AC-9.10 (FR-9, FR-10): Lock and Forget from other tabs arrive through the tab-sync module, which loads on its own. A tab
// that cannot load it is retried once; if that fails too it locks and asks for a reload.
const PASS = "correct horse battery staple";
const MODULE = /\/assets\/tabsync-e2-[^/]+\.js$/;

const unlockHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "Unlock your connections" });
const lockedHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "Coffer is locked" });
const lostHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "This tab was locked" });
const nav = (page: Page) => page.getByRole("navigation", { name: "Main navigation" });

async function unlock(page: Page): Promise<void> {
  await page.getByLabel("Passphrase", { exact: true }).fill(PASS);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
}

/** A tab with a saved connection that is open, and a second one not yet loaded. */
async function twoTabs(browser: Browser) {
  const context = await browser.newContext();
  const first = await context.newPage();
  await enterApp(first, "/files", { passphrase: PASS });
  return { context, first, second: await context.newPage() };
}

test.describe("the tab-sync module does not load", () => {
  // The browser's own line for the request the test refuses. The app's code must add no error of its own.
  test.use({ expectedConsole: /^(Failed to load resource|Loading failed for the module)/ });

  test("AC-9.10 one failure is retried: no message, and a lock in another tab still reaches this one", async ({ browser }) => {
    const { context, first, second } = await twoTabs(browser);
    let requests = 0;
    await second.route(MODULE, (route) => ((requests += 1) === 1 ? route.abort() : route.continue()));
    await second.goto("/");
    await expect(unlockHeading(second)).toBeVisible();
    await expect.poll(() => requests).toBe(2);
    await unlock(second);
    await expect(nav(second)).toBeVisible({ timeout: 15_000 });
    await expect(lostHeading(second)).toHaveCount(0);

    await goToRoute(first, "/settings/security");
    await first.getByRole("button", { name: "Lock now" }).click();
    await first.getByRole("dialog", { name: "Lock Coffer now?" }).getByRole("button", { name: "Lock now" }).click();
    await expect(lockedHeading(second)).toBeVisible({ timeout: 5000 });
    await context.close();
  });

  test("AC-9.10 two failures lock the tab, also one already unlocked, and offer Reload", async ({ browser }) => {
    const { context, second } = await twoTabs(browser);
    let requests = 0;
    const held: Route[] = [];
    await second.route(MODULE, async (route) => {
      requests += 1;
      if (requests === 1) await route.abort();
      else held.push(route);
    });
    await second.goto("/");
    // The retry is still under way: the person unlocks, so this tab now holds keys.
    await expect.poll(() => requests).toBe(2);
    await unlock(second);
    await expect(unlockHeading(second)).toHaveCount(0, { timeout: 15_000 });
    await held[0]?.abort();

    await expect(lostHeading(second)).toBeVisible();
    await expect(second.getByRole("alert")).toContainText("Reload it to continue.");
    await expect(nav(second)).toHaveCount(0);
    const reload = second.getByRole("button", { name: "Reload" });
    await expect(reload).toBeFocused();
    if ((second.viewportSize()?.width ?? 0) < 768) expect((await reload.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(await second.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect((await axeFor(second).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

    // The reload starts over without keys: the saved connection has to be unlocked again.
    await second.unroute(MODULE);
    await reload.click();
    await expect(unlockHeading(second)).toBeVisible();
    await unlock(second);
    await expect(nav(second)).toBeVisible({ timeout: 15_000 });
    await context.close();
  });
});
