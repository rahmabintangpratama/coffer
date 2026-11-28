import { expect, test } from "./test";
import { axeViolations as violations, enterApp, layoutFor } from "./helpers";

const routes = ["/", "/files", "/starred", "/trash", "/storage", "/settings"] as const;
const themes = ["light", "dark"] as const;

test.describe("accessibility (axe, WCAG 2.2 A and AA)", () => {
  for (const colorScheme of themes) {
    for (const route of routes) {
      test(`${route} in ${colorScheme}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme });
        await enterApp(page, route);
        await expect(page.locator("h1")).toBeVisible();
        expect(await violations(page)).toEqual([]);
      });
    }

    test(`open More sheet in ${colorScheme}`, async ({ page }, testInfo) => {
      test.skip(layoutFor(testInfo) !== "compact", "the More sheet exists only below 768 px");
      await page.emulateMedia({ colorScheme });
      await enterApp(page, "/");

      await page.getByRole("button", { name: "More" }).click();
      await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
      expect(await violations(page)).toEqual([]);
    });
  }
});
