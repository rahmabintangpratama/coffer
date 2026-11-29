// @vitest-environment node
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readConfig, renderHeadersFile } from "../deploy/render.ts";
import { startServer } from "../serve/dist-server.ts";
import { checkLive } from "./check.ts";

// `pnpm headers:check --url`: a live deployment is checked by what it sends, here against the repo's own dist server.
const headers = fileURLToPath(new URL("../../public/_headers", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "coffer-live-"));
const subDir = mkdtempSync(join(tmpdir(), "coffer-live-base-"));
let base = "";
let close = () => undefined as unknown;

beforeAll(async () => {
  mkdirSync(join(dir, "assets"));
  mkdirSync(join(dir, "fonts"));
  copyFileSync(headers, join(dir, "_headers"));
  writeFileSync(join(dir, "index.html"), '<!doctype html><script type="module" src="/assets/index-abc.js"></script>');
  writeFileSync(join(dir, "assets", "index-abc.js"), "export {};");
  writeFileSync(join(dir, "theme-init.js"), "");
  writeFileSync(join(dir, "favicon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  writeFileSync(join(dir, "fonts", "ibm-plex-sans-latin-400-normal.woff2"), "x");
  // The same site built for a subpath: the page and the header rules carry the base.
  cpSync(dir, subDir, { recursive: true });
  writeFileSync(join(subDir, "index.html"), '<!doctype html><script type="module" src="/coffer/assets/index-abc.js"></script>');
  writeFileSync(join(subDir, "_headers"), renderHeadersFile(readConfig(), "/coffer/"));
  const server = await startServer(dir, 0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}`;
  close = () => server.close();
});
afterAll(() => { close(); });

describe("headers:check --url", () => {
  it("accepts a deployment that sends the headers of _headers on every path", async () => {
    expect(await checkLive(base)).toEqual([]);
  });

  it("names a missing header and the path it is missing on", async () => {
    const real = fetch;
    const dropping: typeof fetch = async (input, init) => {
      const response = await real(input, init);
      const copy = new Headers(response.headers);
      copy.delete("referrer-policy");
      return new Response(await response.arrayBuffer(), { status: response.status, headers: copy });
    };
    const problems = await checkLive(base, dropping);
    expect(problems).toContain("/: missing header referrer-policy.");
    expect(problems.some((problem) => problem.startsWith("/assets/index-abc.js: missing header referrer-policy"))).toBe(true);
  });

  it("rejects a CSP that was loosened or a cache rule that was changed", async () => {
    const real = fetch;
    const rewriting: typeof fetch = async (input, init) => {
      const response = await real(input, init);
      const copy = new Headers(response.headers);
      copy.set("content-security-policy", (copy.get("content-security-policy") ?? "").replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"));
      copy.set("cache-control", "public, max-age=60");
      return new Response(await response.arrayBuffer(), { status: response.status, headers: copy });
    };
    const text = (await checkLive(base, rewriting)).join("\n");
    expect(text).toContain("script-src");
    expect(text).toContain("'unsafe-inline'");
    expect(text).toContain('Cache-Control is "public, max-age=60"');
  });

  for (const [source, value] of [["the Pages default, with no rule for the file", "public, max-age=0, must-revalidate"], ["a zone's browser cache setting", "max-age=14400"]] as const) {
    it(`rejects theme-init.js served with ${source}`, async () => {
      const real = fetch;
      const rewriting: typeof fetch = async (input, init) => {
        const response = await real(input, init);
        if (!new URL(input instanceof Request ? input.url : input.toString()).pathname.endsWith("/theme-init.js")) return response;
        const copy = new Headers(response.headers);
        copy.set("cache-control", value);
        return new Response(await response.arrayBuffer(), { status: response.status, headers: copy });
      };
      expect(await checkLive(base, rewriting)).toEqual([`/theme-init.js: Cache-Control is "${value}", expected "no-cache".`]);
    });
  }

  /** A host that answers every address it has no file for with the app's page, as Pages does without a 404.html. */
  const fallback = (status: number, cacheControl: string): typeof fetch => async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (!url.pathname.includes("does-not-exist")) return fetch(input, init);
    const page = await fetch(base);
    const headers = new Headers(page.headers);
    headers.set("cache-control", cacheControl);
    return new Response(await page.text(), { status, headers });
  };

  it("ADR-012 rejects a missing asset answered with the page and a year of cache", async () => {
    const text = (await checkLive(base, fallback(200, "public, max-age=31536000, immutable"))).join("\n");
    expect(text).toContain("answered with status 200, expected 404");
    expect(text).toContain("answered with an HTML page");
    expect(text).toContain("may be cached");
  });

  it("ADR-012 rejects a 404 that is the page, or that may be cached", async () => {
    expect(await checkLive(base, fallback(404, "no-store"))).toEqual([expect.stringContaining("answered with an HTML page")]);
    const text = (await checkLive(base, fallback(404, "public, max-age=14400"))).join("\n");
    expect(text).toContain("may be cached");
  });

  it("ADR-012 asks for the missing asset with a query no cache has seen", async () => {
    const asked: string[] = [];
    await checkLive(base, (input, init) => { asked.push(input instanceof Request ? input.url : input.toString()); return fetch(input, init); });
    expect(asked.find((url) => url.includes("does-not-exist"))).toMatch(/\/assets\/does-not-exist\.js\?check=[0-9a-z]+$/);
  });

  it("reports an unreachable address and a path that is not 200", async () => {
    expect((await checkLive("http://127.0.0.1:1")).join("\n")).toContain("Could not reach");
    const notFound: typeof fetch = (input) => {
      const root = new URL(input instanceof Request ? input.url : input.toString()).pathname === "/";
      return Promise.resolve(new Response(root ? "<html></html>" : "no", { status: root ? 200 : 404 }));
    };
    expect((await checkLive(base, notFound)).join("\n")).toContain("status 404, expected 200");
  });

  it("ADR-010 checks a deployment under a path, and lets index.html redirect to the folder", async () => {
    const sub = await startServer(subDir, 0, { base: "/coffer/" });
    const address = `http://127.0.0.1:${(sub.address() as AddressInfo).port.toString()}/coffer`;
    try {
      expect(await checkLive(address)).toEqual([]);
      const redirecting: typeof fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input.toString());
        if (url.pathname === "/coffer/index.html") return Promise.resolve(new Response(null, { status: 308, headers: { location: "/coffer/" } }));
        return fetch(input, init);
      };
      expect(await checkLive(address, redirecting)).toEqual([]);
    } finally {
      sub.close();
    }
  });
});
