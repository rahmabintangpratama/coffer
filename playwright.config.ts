import { defineConfig, devices } from "@playwright/test";
import { APP_ORIGIN, WEBKIT_OMITTED_HEADER, WEBKIT_ORIGIN } from "./tests/e2e/origins.ts";

// Layout is verified at the three design widths in Chromium and WebKit, and at the two ends (375 and 1440) in Firefox.
// Chromium covers Chrome and Edge; WebKit covers Safari (iOS Safari 16.4+ is mandatory); Firefox covers the rest of C-29.
const viewports = [
  { name: "375", width: 375, height: 812 },
  { name: "768", width: 768, height: 1024 },
  { name: "1440", width: 1440, height: 900 },
] as const;
const engines = [
  { name: "chromium", device: devices["Desktop Chrome"], widths: ["375", "768", "1440"] },
  { name: "webkit", device: devices["Desktop Safari"], widths: ["375", "768", "1440"] },
  { name: "firefox", device: devices["Desktop Firefox"], widths: ["375", "1440"] },
] as const;

// The e2e server, which logs what it receives. COFFER_E2E_SERVER=preview serves the same build with `vite preview`
// instead, every project with every header, to tell a fault of our server from one of the browser
// (.github/workflows/e2e-bisect.yml).
const preview = process.env.COFFER_E2E_SERVER === "preview";
const distServer = (origin: string, log: string) => `node scripts/serve/dist-server.ts --port ${new URL(origin).port} --log server-logs/${log}.log`;
const server = preview ? `pnpm exec vite preview --config scripts/serve/vite-preview.config.ts` : distServer(APP_ORIGIN, "dist-server");
// A server left running is reused outside CI.
const reuseExistingServer = !process.env.CI;

export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // One retry in CI only. A test that needs it is reported as flaky in the run summary (scripts/ci/e2e-summary.ts), never hidden.
  retries: process.env.CI ? 1 : 0,
  // Each CI job runs one project; two workers keep a 4-core runner from being overloaded while the server and the S3 fixture run beside it.
  workers: process.env.CI ? 2 : undefined,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  // Blob reports are merged across the matrix jobs into one HTML report and one summary.
  reporter: process.env.CI ? [["github"], ["blob"]] : "list",
  use: {
    baseURL: APP_ORIGIN,
    // Kept for every failed attempt, so the first failure of a flaky test has a trace even though its retry passes.
    trace: "retain-on-failure",
  },
  projects: engines.flatMap((engine) =>
    viewports
      .filter((viewport) => (engine.widths as readonly string[]).includes(viewport.name))
      .map((viewport) => ({
        name: `${engine.name}-${viewport.name}`,
        use: {
          ...engine.device,
          viewport: { width: viewport.width, height: viewport.height },
          // WebKit has its own server, without the opener policy (C-67).
          ...(engine.name === "webkit" && !preview ? { baseURL: WEBKIT_ORIGIN } : {}),
        },
      })),
  ),
  // Started in this order, so the build of the first is there for the second.
  webServer: [
    {
      // Serves dist with its _headers, so every e2e test runs under the real CSP.
      // The cap is lowered so the "Load all" cap message can be shown with a few thousand objects.
      command: `VITE_COFFER_LOAD_ALL_CAP=3000 VITE_COFFER_AUTOLOCK_TEST_MS=4000 pnpm build && ${server}`,
      url: APP_ORIGIN,
      reuseExistingServer,
      timeout: 120_000,
    },
    ...(preview
      ? []
      : [{ command: `${distServer(WEBKIT_ORIGIN, "dist-server-webkit")} --omit-header ${WEBKIT_OMITTED_HEADER}`, url: WEBKIT_ORIGIN, reuseExistingServer }]),
  ],
});
