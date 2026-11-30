import { afterEach, describe, expect, it, vi } from "vitest";

// AC-11.8, SE-12: Forget reloads the page, so what it has to say travels in the address, once.
afterEach(() => { vi.resetModules(); window.history.replaceState(null, "", "/"); });

describe("uploads that may remain", () => {
  it("is said after a reload that carries the mark, and the mark goes from the address", async () => {
    window.history.replaceState(null, "", "/#uploads-left");
    const { useLeftover } = await import("./leftover");
    expect(useLeftover.getState().shown).toBe(true);
    expect(window.location.hash).toBe("");
    useLeftover.getState().dismiss();
    expect(useLeftover.getState().shown).toBe(false);
  });

  it("is not said on any other address", async () => {
    window.history.replaceState(null, "", "/#/files");
    const { useLeftover } = await import("./leftover");
    expect(useLeftover.getState().shown).toBe(false);
    expect(window.location.hash).toBe("#/files");
  });
});
