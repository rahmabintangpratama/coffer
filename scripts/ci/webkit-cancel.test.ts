// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Cancellations, cancelledMessage } from "../../tests/e2e/webkit-cancel.ts";

// OQ-46: what the end-to-end guard lets through while a page reloads or a download starts in WebKit, and nothing else.
const URL_ = "http://127.0.0.1:9000/bucket/?delimiter=%2F&list-type=2&prefix=";
/** The page error Playwright makes of a WebKit console error: split at the first colon, the message after the next character. */
const asPageError = (text: string) => ({ name: text.slice(0, text.indexOf(":")), message: text.slice(text.indexOf(":") + 2) });

describe("the WebKit message for a request it cancelled", () => {
  it("is exactly WebKit's text, as Playwright hands it over", () => {
    expect(cancelledMessage(URL_)).toBe(`Fetch API cannot load ${URL_} due to access control checks.`);
    expect(asPageError(cancelledMessage(URL_))).toEqual({ name: "Fetch API cannot load http", message: `/127.0.0.1:9000/bucket/?delimiter=%2F&list-type=2&prefix= due to access control checks.` });
  });

  it("is let through once for each request that was under way", () => {
    const allowed = new Cancellations();
    allowed.expect([URL_]);
    expect(allowed.take(asPageError(cancelledMessage(URL_)))).toBe(true);
    expect(allowed.take(asPageError(cancelledMessage(URL_)))).toBe(false);
  });

  it("is refused for another request, outside a flow, and after the flow is over", () => {
    const allowed = new Cancellations();
    expect(allowed.take(asPageError(cancelledMessage(URL_)))).toBe(false);
    allowed.expect([URL_]);
    expect(allowed.take(asPageError(cancelledMessage(`${URL_}docs`)))).toBe(false);
    allowed.clear();
    expect(allowed.take(asPageError(cancelledMessage(URL_)))).toBe(false);
  });

  it("lets no other wording through, however close", () => {
    const allowed = new Cancellations();
    allowed.expect([URL_]);
    for (const text of [
      `Fetch API cannot load ${URL_} due to access control checks`,
      `Fetch API cannot load ${URL_} due to access control checks. Retrying.`,
      `XMLHttpRequest cannot load ${URL_} due to access control checks.`,
      `Fetch API cannot load ${URL_} due to a Content Security Policy.`,
    ]) expect(allowed.take(asPageError(text)), text).toBe(false);
    expect(allowed.take({ name: "TypeError", message: "Load failed" })).toBe(false);
    expect(allowed.take(asPageError(cancelledMessage(URL_)))).toBe(true);
  });
});
