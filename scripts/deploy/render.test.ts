// @vitest-environment node
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkHeaders, parseHeaders } from "../headers/check.ts";
import { renderThemeInit } from "../boot/render.ts";
import { normalizeBase } from "./base.ts";
import { drift } from "./generate.ts";
import { dockerArgs, IMAGES } from "./serve.ts";
import { cspValue, metaTags, readConfig, renderCaddy, renderHeadersFile, renderNginx, renderVercel } from "./render.ts";

// ADR-010: one source for the headers, rendered for each host.
const config = readConfig();
const repo = fileURLToPath(new URL("../../", import.meta.url));
const policy = cspValue(config.csp);

describe("host configurations from deploy/headers.json", () => {
  it("are committed as generated", () => {
    expect(drift(repo, config)).toEqual([]);
  });

  it("ADR-012 a stale boot script shows as drift", () => {
    expect(renderThemeInit()).toContain("coffer-boot");
    expect(drift(mkdtempSync(join(tmpdir(), "coffer-drift-")), config)).toContain("public/theme-init.js");
  });

  it("a change to the source shows as drift in every file", () => {
    expect(drift(repo, { ...config, headers: { ...config.headers, "Referrer-Policy": "origin" } })).toHaveLength(4);
  });

  it("the source satisfies the security spec (technical-spec 11.2), at the root and under a base", () => {
    expect(checkHeaders(parseHeaders(renderHeadersFile(config)))).toEqual([]);
    expect(checkHeaders(parseHeaders(renderHeadersFile(config, "/coffer/")), "/coffer/")).toEqual([]);
  });

  it("every target carries every header and cache value", () => {
    for (const render of [renderHeadersFile, renderNginx, renderCaddy, renderVercel]) {
      const text = render(config);
      for (const value of [policy, ...Object.values(config.headers), ...config.cache.map((rule) => rule.value)]) expect(text).toContain(value);
    }
  });

  it("every target asks for the page and theme-init.js to be revalidated", () => {
    const paths = ["/", "/index.html", "/theme-init.js"];
    const file = parseHeaders(renderHeadersFile(config));
    const nginx = renderNginx(config);
    const caddy = renderCaddy(config);
    const vercel = (JSON.parse(renderVercel(config)) as { headers: { source: string; headers: { key: string; value: string }[] }[] }).headers;
    for (const path of paths) {
      expect(file[path]).toEqual({ "cache-control": "no-cache" });
      expect(nginx).toContain(`"~^(200|206|304):${path.replaceAll(".", "\\\\.")}$" "no-cache";`);
      expect(vercel.filter((rule) => rule.source === path).map((rule) => rule.headers)).toEqual([[{ key: "Cache-Control", value: "no-cache" }]]);
    }
    expect(caddy).toContain('path /index.html /theme-init.js\n\t}\n\theader @cache1 Cache-Control "no-cache"\n\theader / Cache-Control "no-cache"');
  });

  it("a base prefixes every path", () => {
    expect(renderHeadersFile(config, "/coffer/")).toContain("\n/coffer/assets/*\n");
    expect(renderNginx(config, "/coffer/")).toContain('"~^(200|206|304):/coffer/assets/"');
    expect(renderCaddy(config, "/coffer/")).toContain("path /coffer/assets/* /coffer/fonts/*");
    expect(renderVercel(config, "/coffer/")).toContain('"source": "/coffer/assets/(.*)"');
  });

  it("nginx caches only responses that carry a file, and matches whole paths", () => {
    const text = renderNginx(config);
    expect(text).toContain('"~^(200|206|304):/$" "no-cache";');
    expect(text).toContain('"~^(200|206|304):/favicon\\\\.svg$"');
    expect(text).toContain('"~^404:" "no-store";');
  });

  it("ADR-012 nginx and Caddy answer what they do not have with a 404 that no cache keeps", () => {
    const nginx = renderNginx(config, "/coffer/");
    expect(nginx).toContain("error_page 404 /coffer/404.html;");
    expect(nginx).toContain("error_page 404 /coffer/assets/404.html;");
    const caddy = renderCaddy(config);
    expect(caddy).toContain('handle_errors {\n\t\theader Cache-Control "no-store"\n\t\trespond "Not found" {err.status_code}\n\t}');
    expect(caddy).toContain("error /_headers 404");
  });

  it("the meta policy leaves out frame-ancestors and nothing else", () => {
    const [csp = "", referrer = ""] = metaTags(config);
    expect(csp).not.toContain("frame-ancestors");
    expect(csp).toContain("script-src 'self'; ");
    expect(csp.match(/-src/g)).toHaveLength(policy.match(/-src/g)?.length ?? 0);
    expect(referrer).toBe('<meta name="referrer" content="no-referrer" />');
  });
});

describe("COFFER_BASE", () => {
  it("is / by default and always ends with /", () => {
    expect([undefined, "", "/", "/coffer", "/a/b/"].map(normalizeBase)).toEqual(["/", "/", "/", "/coffer/", "/a/b/"]);
  });

  it("refuses anything but a plain absolute path", () => {
    for (const value of ["coffer", "https://example.test/x", "/a/../b", "/a b/", '/a"/', "//"]) expect(() => normalizeBase(value)).toThrow("COFFER_BASE");
  });
});

describe("serving the generated configurations in a container", () => {
  it("mounts dist below the base and publishes on loopback only", () => {
    const args = dockerArgs("nginx", "/repo/dist", "/tmp/x/config", "/coffer/", 4173).join(" ");
    expect(args).toContain("-p 127.0.0.1:4173:8080");
    expect(args).toContain("-v /repo/dist:/usr/share/nginx/html/coffer:ro");
    expect(dockerArgs("caddy", "/repo/dist", "/c", "/", 4173).join(" ")).toContain("-v /repo/dist:/srv:ro");
  });

  it("pins each image by digest", () => {
    for (const image of Object.values(IMAGES)) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
  });
});
