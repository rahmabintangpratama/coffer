import { type Locator } from "@playwright/test";
import { expect, test } from "./test";
import { enterApp } from "./helpers";

// NFR-12, design button-states: every <select> draws the app's chevron 12 px from its right edge, with room for it.
async function chevronInset(select: Locator): Promise<{ inset: number; padding: number; appearance: string; clicks: string }> {
  const box = await select.boundingBox();
  const chevron = select.locator("xpath=following-sibling::*[@data-component='SelectChevron']");
  const icon = await chevron.boundingBox();
  const style = await select.evaluate((element) => { const css = getComputedStyle(element); return { padding: parseFloat(css.paddingRight), appearance: css.appearance }; });
  const clicks = await chevron.evaluate((element) => getComputedStyle(element).pointerEvents);
  return { inset: box && icon ? Math.round(box.x + box.width - (icon.x + icon.width)) : -1, padding: style.padding, appearance: style.appearance, clicks };
}

test("NFR-12 the sort select keeps their chevron 12 px in, with room for the text", async ({ page }) => {
  await enterApp(page, "/files");
  // Density changes rows, not the toolbar; the 375 px (48 px) and desktop (40 px) controls come from the projects.
  const sort = page.locator("#files-sort");
  await expect(sort).toBeVisible({ timeout: 15_000 });
  const measured = await chevronInset(sort);
  expect(measured.appearance).toBe("none");
  expect(measured.clicks).toBe("none");
  expect(Math.abs(measured.inset - 12)).toBeLessThanOrEqual(1);
  expect(measured.padding).toBeGreaterThanOrEqual(36);
  // The keyboard still works the native way.
  await page.locator("#files-sort").selectOption("size");
  await expect(page.locator("#files-sort")).toHaveValue("size");
});

test("NFR-12 the jurisdiction select in a provider form", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Connect a bucket" }).click();
  await page.getByRole("button", { name: /Cloudflare R2/ }).first().click();
  const select = page.locator("select").first();
  await expect(select).toBeVisible();
  const measured = await chevronInset(select);
  expect(measured.appearance).toBe("none");
  expect(Math.abs(measured.inset - 12)).toBeLessThanOrEqual(1);
  expect(measured.padding).toBeGreaterThanOrEqual(36);
});
