// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isolationProblems, openerPolicyProblems } from "./isolation.ts";
import { readConfig, TARGETS } from "./render.ts";

// C-67: the WebKit e2e server serves without Cross-Origin-Opener-Policy; no host configuration ever does.
const config = readConfig();
const repo = fileURLToPath(new URL("../../", import.meta.url));
const committed = (path: string): string => readFileSync(`${repo}${path}`, "utf8");
const without = (): typeof config => ({ ...config, headers: Object.fromEntries(Object.entries(config.headers).filter(([name]) => name !== "Cross-Origin-Opener-Policy")) });

describe("Cross-Origin-Opener-Policy in every host configuration (C-67)", () => {
  it("passes on the committed source and files", () => {
    expect(isolationProblems(config, committed)).toEqual([]);
  });

  it("fails when the source drops the header, in the source and in every file made from it", () => {
    const rendered = without();
    const problems = isolationProblems(rendered, (path) => TARGETS[path]?.(rendered));
    expect(problems).toContain('deploy/headers.json: Cross-Origin-Opener-Policy must be "same-origin".');
    for (const path of Object.keys(TARGETS)) expect(problems.some((problem) => problem.startsWith(`${path}:`))).toBe(true);
  });

  it("fails when the source weakens the header", () => {
    expect(isolationProblems({ ...config, headers: { ...config.headers, "Cross-Origin-Opener-Policy": "same-origin-allow-popups" } }, committed)).not.toEqual([]);
  });

  it("fails on a committed file that lacks it, or is missing", () => {
    for (const path of Object.keys(TARGETS)) {
      const stripped = isolationProblems(config, (file) => (file === path ? committed(file).replaceAll("Cross-Origin-Opener-Policy", "X-Removed") : committed(file)));
      expect(stripped).toEqual([`${path}: Cross-Origin-Opener-Policy is not set.`]);
      expect(isolationProblems(config, (file) => (file === path ? undefined : committed(file)))).toEqual([`${path}: not found.`]);
    }
  });

  it("fails on a line that removes or weakens it next to the right one", () => {
    const good = 'add_header Cross-Origin-Opener-Policy "same-origin" always;\n';
    expect(openerPolicyProblems("x", good)).toEqual([]);
    for (const bad of ["header -Cross-Origin-Opener-Policy", "proxy_hide_header Cross-Origin-Opener-Policy;", "  cross-origin-opener-policy: unsafe-none", 'Cross-Origin-Opener-Policy "same-origin-allow-popups"']) {
      expect(openerPolicyProblems("x", `${good}${bad}\n`)).toEqual(["x: Cross-Origin-Opener-Policy is removed or changed."]);
    }
  });

  it("does not count a comment", () => {
    expect(openerPolicyProblems("x", "# Cross-Origin-Opener-Policy: same-origin\n")).toEqual(["x: Cross-Origin-Opener-Policy is not set."]);
  });
});
