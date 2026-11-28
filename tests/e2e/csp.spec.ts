import { expect, test } from "./test";
import { collectErrors, cspViolations, destinations, enterApp, goToRoute, layoutFor, navigateTo, recordCspViolations } from "./helpers";

// The e2e server applies dist/_headers, so this runs under the real policy. WebKit's server leaves out the opener
// policy (origins.ts, C-67); `vite preview` (the bisect run) does not.
test.describe("Content Security Policy", () => {
  test("the document is served with the CSP and the other security headers", async ({ page, browserName }) => {
    const response = await page.goto("/");
    const headers = response?.headers() ?? {};
    expect(headers["content-security-policy"]).toContain("default-src 'none'");
    expect(headers["content-security-policy"]).toContain("script-src 'self'");
    expect(headers["referrer-policy"]).toBe("no-referrer");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    const omitted = browserName === "webkit" && process.env.COFFER_E2E_SERVER !== "preview";
    expect(headers["cross-origin-opener-policy"]).toBe(omitted ? undefined : "same-origin");
  });

  test("using the whole shell causes no CSP violation and no console error", async ({ page }, testInfo) => {
    const layout = layoutFor(testInfo);
    await recordCspViolations(page);
    const errors = collectErrors(page);

    await enterApp(page, "/");
    for (const name of destinations) await navigateTo(page, layout, name);

    // Theme change, then layers (these create the most DOM and styles). Settings is a list below 768 px and Security beside the nav above.
    await goToRoute(page, "/settings/appearance");
    await page.getByRole("radio", { name: "Dark" }).check();
    await page.getByRole("radio", { name: "System" }).check();
    if (layout === "compact") {
      await page.getByRole("button", { name: "More" }).click();
      await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
      await page.keyboard.press("Escape");
    }
    if (layout === "sidebar") {
      await page.getByRole("button", { name: "Collapse sidebar" }).click();
    }
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    expect(await cspViolations(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
