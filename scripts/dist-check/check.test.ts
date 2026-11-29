// @vitest-environment node
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDist } from "./check";

function dist(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "coffer-dist-"));
  for (const file of files) {
    const path = join(root, file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "x");
  }
  return root;
}
const GOOD = ["index.html", "_headers", "theme-init.js", "manifest.webmanifest", "favicon.svg", "assets/index-e2-abcd1234.js", "assets/index-e2-abcd1234.css", "assets/pdf.worker.min-e2-Ab_c-d12.mjs", "404.html", "assets/404.html", "fonts/ibm-plex-sans-latin-400-normal.woff2", "fonts/OFL.txt", "icons/favicon.ico", "icons/apple-touch-icon.png"];

describe("dist allowlist (C-22)", () => {
  it("accepts the allowlist, index.html and hashed assets", () => {
    expect(checkDist(dist(GOOD))).toEqual([]);
  });
  it("rejects the agent docs that public/ carries", () => {
    const problems = checkDist(dist([...GOOD, "AGENTS.md", "CLAUDE.md"]));
    expect(problems.join("\n")).toMatch(/Unexpected top-level entry: AGENTS\.md/);
    expect(problems.join("\n")).toMatch(/Unexpected top-level entry: CLAUDE\.md/);
  });
  it("rejects source maps, unhashed assets, stray fonts and icons", () => {
    const problems = checkDist(dist([...GOOD, "assets/index-e2-abcd1234.js.map", "assets/plain.js", "fonts/notes.md", "icons/readme.txt"])).join("\n");
    expect(problems).toMatch(/Source map/);
    expect(problems).toMatch(/Unhashed file in assets\/: assets\/plain\.js/);
    expect(problems).toMatch(/Unexpected file in fonts\//);
    expect(problems).toMatch(/Unexpected file in icons\//);
  });
  it("ADR-010 reports an address outside the base of a subpath build", () => {
    const root = dist(GOOD);
    writeFileSync(join(root, "index.html"), '<script src="/coffer/theme-init.js"></script><link href="/favicon.svg" /><a href="https://example.test/x">x</a>');
    writeFileSync(join(root, "assets", "index-e2-abcd1234.css"), 'a{src:url("/fonts/a.woff2")}b{src:url(/coffer/fonts/b.woff2)}');
    const problems = checkDist(root, "/coffer/");
    expect(problems).toHaveLength(2);
    expect(problems.join("\n")).toContain("/favicon.svg");
    expect(problems.join("\n")).toContain("/fonts/a.woff2");
    expect(checkDist(root)).toEqual([]);
  });
  it("ADR-012 reports an asset whose name does not leave the old caches behind", () => {
    expect(checkDist(dist([...GOOD, "assets/jsx-runtime-abcd1234.js"])).join("\n")).toContain("without the e2 name part: assets/jsx-runtime-abcd1234.js");
  });
  it("ADR-012 reports a missing 404 page: without it Pages answers any address with the app", () => {
    expect(checkDist(dist(GOOD.filter((file) => file !== "404.html"))).join("\n")).toMatch(/^404\.html is missing/m);
    expect(checkDist(dist(GOOD.filter((file) => file !== "assets/404.html"))).join("\n")).toMatch(/^assets\/404\.html is missing/m);
    const root = dist(GOOD);
    writeFileSync(join(root, "assets", "404.html"), "<!doctype html><title>x</title>");
    expect(checkDist(root).join("\n")).toMatch(/assets\/404\.html must not be a page/);
  });
  it("reports a missing index.html", () => {
    expect(checkDist(dist(GOOD.filter((file) => file !== "index.html"))).join("\n")).toMatch(/index\.html is missing/);
  });
});
