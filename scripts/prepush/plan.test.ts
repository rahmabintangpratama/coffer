// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { ALWAYS, argumentsOf, notRun, runSteps, selectSpecs, type Step, stepsFor } from "./plan.ts";

// `pnpm prepush` (C-75): what is run before a push, in which order, and what is left to CI.
const all = ["tests/e2e/files.spec.ts", "tests/e2e/layout-shift.spec.ts", "tests/e2e/polish.spec.ts", "tests/e2e/vault.spec.ts"];
const exists = (path: string) => all.includes(path);

describe("the specs a push runs", () => {
  it("are the ones the diff touches and the app-bar layout spec, each once", () => {
    const changed = ["src/app/AppBar.tsx", "tests/e2e/polish.spec.ts", "tests/e2e/layout-shift.spec.ts", "docs/product-spec.md"];
    expect(selectSpecs(changed, [], exists).specs).toEqual(["tests/e2e/layout-shift.spec.ts", "tests/e2e/polish.spec.ts"]);
  });

  it("are at least the layout spec", () => {
    expect(selectSpecs([], [], exists).specs).toEqual([...ALWAYS]);
  });

  it("leave out a deleted spec", () => {
    expect(selectSpecs(["tests/e2e/gone.spec.ts"], [], exists).specs).toEqual([...ALWAYS]);
  });

  it("include the ones named by hand, and refuse a name that is not a spec", () => {
    expect(selectSpecs([], ["tests/e2e/vault.spec.ts"], exists).specs).toContain("tests/e2e/vault.spec.ts");
    expect(() => selectSpecs([], ["tests/e2e/valut.spec.ts"], exists)).toThrow("tests/e2e/valut.spec.ts");
    expect(() => selectSpecs([], ["src/app/App.tsx"], () => true)).toThrow("src/app/App.tsx");
  });

  it("report a changed shared test file instead of running the whole suite for it", () => {
    const changed = ["tests/e2e/helpers.ts", "tests/integration/client.ts", "tests/fixtures/preview/sample.png", "playwright.config.ts", "tests/integration/list.test.ts", "tests/AGENTS.md"];
    const selection = selectSpecs(changed, [], exists);
    expect(selection.specs).toEqual([...ALWAYS]);
    expect(selection.shared).toEqual(["playwright.config.ts", "tests/e2e/helpers.ts", "tests/fixtures/preview/sample.png", "tests/integration/client.ts"]);
  });
});

describe("the steps", () => {
  const steps = stepsFor(["tests/e2e/layout-shift.spec.ts"]);

  it("run the gates, the fixture, the specs in Chromium at 375 and 1440, then Lighthouse", () => {
    expect(steps.map((step) => [step.command, ...step.args].join(" "))).toEqual([
      "pnpm gates",
      "docker compose -f tests/integration/docker-compose.yml up -d --wait",
      "pnpm exec playwright test tests/e2e/layout-shift.spec.ts --project=chromium-375 --project=chromium-1440",
      "pnpm lighthouse",
    ]);
  });

  it("stop at the first one that fails, and say what was not reached", () => {
    const exec = vi.fn((step: Step) => (step.name.startsWith("e2e") ? 1 : 0));
    const result = runSteps(steps, exec);
    expect(exec).toHaveBeenCalledTimes(3);
    expect(result.passed).toEqual(["gates", "S3 fixture"]);
    expect(result.failed).toBe("e2e (chromium-375, chromium-1440)");
    expect(result.notReached).toEqual(["Lighthouse"]);
  });

  it("report success only when every one passed", () => {
    const result = runSteps(steps, () => 0);
    expect(result).toMatchObject({ failed: null, notReached: [] });
    expect(result.passed).toHaveLength(4);
  });
});

describe("what is left to CI", () => {
  it("names the browsers and widths never run here, how many specs were not selected and the other jobs", () => {
    const text = notRun({ specs: ["tests/e2e/layout-shift.spec.ts"], shared: ["tests/e2e/helpers.ts"] }, all).join("\n");
    for (const expected of ["chromium-768", "webkit-375", "webkit-768", "webkit-1440", "firefox-375", "firefox-1440", "3 of 4 specs", "tests/e2e/helpers.ts", "integration", "size:check", "deploy-hosts"]) expect(text).toContain(expected);
  });
});

describe("arguments", () => {
  it("takes spec paths and an optional base", () => {
    expect(argumentsOf(["--", "tests/e2e/vault.spec.ts", "--base", "abc123"])).toEqual({ base: "abc123", extra: ["tests/e2e/vault.spec.ts"] });
    expect(argumentsOf([])).toEqual({ base: null, extra: [] });
  });

  it("refuses an unknown option and a base without a value", () => {
    expect(() => argumentsOf(["--no-lighthouse"])).toThrow("--no-lighthouse");
    expect(() => argumentsOf(["--base"])).toThrow("--base");
  });
});
