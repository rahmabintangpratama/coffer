import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEAVING_MS, untilStaying } from "./leaving";

const settled = async (promise: Promise<void>) => {
  let done = false;
  void promise.then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(0);
  return () => done;
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  window.dispatchEvent(new Event("pageshow"));
  vi.useRealTimers();
});

describe("AC-42.12 a page that is leaving", () => {
  it("holds nothing back while the page stays", async () => {
    expect((await settled(untilStaying()))()).toBe(true);
  });

  it.each(["beforeunload", "pagehide"])("after %s holds a failure until the page has stayed long enough", async (type) => {
    window.dispatchEvent(new Event(type));
    const done = await settled(untilStaying());
    await vi.advanceTimersByTimeAsync(LEAVING_MS - 1);
    expect(done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done()).toBe(true);
  });

  it("forgets it when the page is shown again", async () => {
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pageshow"));
    expect((await settled(untilStaying()))()).toBe(true);
  });
});
