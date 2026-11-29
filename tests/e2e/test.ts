import { type BrowserContext, type Download, expect, type Page, type Request, test as base } from "@playwright/test";
import { startScratch } from "./scratch";
import { Cancellations } from "./webkit-cancel";

/**
 * The `test` every spec uses. It adds one automatic guard (M10, C-31, NFR-2): in every test, in every page of every context
 * the test opens, there must be zero Content-Security-Policy violations and zero console errors or uncaught page errors. The
 * app runs under the real `_headers` (scripts/serve/dist-server.ts), so a violation here is a violation in production.
 *
 * The one thing let through without a word is the browser's own line for an HTTP error status from the S3 fixture
 * ("Failed to load resource: the server responded with a status of 404"): a HEAD for a key that does not exist, or the
 * connection test's probe of the endpoint root, is an answer the app expects and handles. A test that provokes a failure on
 * purpose (a CORS block, an offline endpoint) says so with `test.use({ expectedConsole: /pattern/ })`. A reload and a
 * download go through `reloadPage` and `downloadFrom`, which let through WebKit's own line for each request it cancels
 * then (OQ-46), by its whole text, only in WebKit and only for that flow.
 */
interface GuardOptions {
  /**
   * Console messages this test causes on purpose, as one pattern (an array would be read by Playwright as a value-and-options
   * pair). Anything else that is an error still fails the test.
   */
  expectedConsole: RegExp | null;
}

const FIXTURE_PORT = ":9000/";
const EXPECTED_CONSOLE = "expected-console";

/**
 * The one message let through everywhere besides the fixture's status lines. A ResizeObserver callback that resizes what it
 * observes makes the browser say this once per frame; the HTML spec says it is not an error (nothing is lost, the rest is
 * delivered next frame), and the engines report it through window.onerror anyway (WebKit does, and Chromium can).
 */
const BENIGN = /^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/;

/**
 * What the three engines log when a request is blocked on purpose: a missing CORS rule, a loopback permission that was denied,
 * or a port the browser refuses. The wording differs per engine; the meaning does not.
 */
export const PROVOKED_NETWORK_FAILURE =
  /blocked by CORS policy|is not allowed by Access-Control-Allow-Origin|due to access control checks|Cross-Origin Request Blocked|restricted network port|Load failed|NetworkError when attempting to fetch resource|^Failed to load resource: (net::ERR_|Origin )/;

/**
 * Say, inside one test, that it causes this console message (or CSP report, written `<directive> <blocked uri>`) on purpose.
 * For a single test in a file that otherwise has none; `test.use({ expectedConsole })` is for a whole group.
 */
export function expectConsole(pattern: RegExp): void {
  test.info().annotations.push({ type: EXPECTED_CONSOLE, description: pattern.source });
}
const STATUS_LINE = /^Failed to load resource: the server responded with a status of \d{3}/;

/** For each guarded page: its fetches under way, and the cancellation messages a flow is allowed to cause. */
const tracked = new WeakMap<Page, { underWay: Set<Request>; cancellations: Cancellations }>();

/** Run a reload or a download, in which WebKit cancels what the page is still fetching (OQ-46). */
async function cancelling<T>(page: Page, flow: () => Promise<T>): Promise<T> {
  const state = tracked.get(page);
  if (!state) throw new Error("This page is not guarded: use a page of the test's own browser.");
  if (page.context().browser()?.browserType().name() !== "webkit") return flow();
  state.cancellations.expect([...state.underWay].map((request) => request.url()));
  const started = (request: Request) => { if (request.resourceType() === "fetch") state.cancellations.expect([request.url()]); };
  page.on("request", started);
  try {
    const result = await flow();
    // Two frames, so that what the flow cancelled has been reported before the allowance ends.
    await page.evaluate(() => new Promise<void>((resolve) => { requestAnimationFrame(() => { requestAnimationFrame(() => { resolve(); }); }); }));
    return result;
  } finally {
    page.off("request", started);
    state.cancellations.clear();
  }
}

/** `page.reload()`, as every spec does it. */
export const reloadPage = (page: Page) => cancelling(page, () => page.reload());

/**
 * Do what starts a download, and hand back the download. A request the page begins while the download is being handed over
 * is not let through: WebKit refuses it without sending it, so there is no request to match its line against. A test whose
 * page would begin one waits for it before it downloads (OQ-46).
 */
export const downloadFrom = (page: Page, start: () => Promise<unknown>): Promise<Download> =>
  cancelling(page, async () => {
    const download = page.waitForEvent("download");
    await start();
    return download;
  });

/** The page-side recorder: every `securitypolicyviolation` is reported to the test as soon as it happens. */
const recordViolations = () => {
  document.addEventListener("securitypolicyviolation", (event) => {
    (window as unknown as { __cofferCsp: (report: string) => void }).__cofferCsp(`${event.violatedDirective} blocked ${event.blockedURI || "(inline)"}`);
  });
};

export const test = base.extend<GuardOptions & { guard: undefined; scratch: undefined }>({
  // Set up before the page and so torn down after it: nothing still running in the browser writes once cleaning starts.
  scratch: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern.
    async ({}, use) => {
      const clean = startScratch();
      await use(undefined);
      await clean();
    },
    { auto: true, timeout: 60_000 },
  ],
  expectedConsole: [null, { option: true }],
  guard: [
    async ({ browser, expectedConsole }, use, testInfo) => {
      const problems: string[] = [];
      const attached = new WeakSet<Page>();
      // What the whole file allows (the option) and what the running test allows by calling `expectConsole`.
      const allowed = (text: string): boolean =>
        BENIGN.test(text) ||
        expectedConsole?.test(text) === true ||
        testInfo.annotations.some((note) => note.type === EXPECTED_CONSOLE && new RegExp(note.description ?? "(?!)").test(text));

      const attach = (page: Page) => {
        if (attached.has(page)) return;
        attached.add(page);
        const state = { underWay: new Set<Request>(), cancellations: new Cancellations() };
        tracked.set(page, state);
        page.on("request", (request) => { if (request.resourceType() === "fetch") state.underWay.add(request); });
        for (const done of ["requestfinished", "requestfailed"] as const) page.on(done as "requestfinished", (request) => { state.underWay.delete(request); });
        page.on("console", (message) => {
          if (message.type() !== "error") return;
          const text = message.text();
          if (STATUS_LINE.test(text) && message.location().url.includes(FIXTURE_PORT)) return;
          if (allowed(text)) return;
          problems.push(`console error: ${text}`);
        });
        page.on("pageerror", (error) => {
          if (allowed(error.message) || state.cancellations.take(error)) return;
          problems.push(`uncaught error: ${error.message}`);
        });
      };

      const instrument = async (context: BrowserContext) => {
        await context.exposeBinding("__cofferCsp", (_source, report: string) => { if (!allowed(report)) problems.push(`CSP violation: ${report}`); });
        await context.addInitScript(recordViolations);
        for (const page of context.pages()) attach(page);
        context.on("page", attach);
      };

      // Contexts a test opens itself (two tabs, a storage state) go through the same browser, so they are guarded too.
      const open = browser.newContext.bind(browser);
      browser.newContext = async (...args: Parameters<typeof open>) => {
        const context = await open(...args);
        await instrument(context);
        return context;
      };

      await use(undefined);
      browser.newContext = open;
      expect(problems, `${testInfo.title}: the page logged errors or broke the CSP`).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
