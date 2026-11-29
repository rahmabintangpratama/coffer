import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mergeCopy } from "../copy/check.ts";

// What shows when the app cannot (ADR-012): public/theme-init.js with the boot watchdog, and the 404 page. Neither can use
// the app's copy loader or style sheets, so their strings come from the copy files and their values from the token CSS at
// build time. `pnpm deploy:build` writes the script and `pnpm deploy:check` fails when it is stale.

const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

export function bootCopy(): (key: string) => string {
  const { keys, problems } = mergeCopy(JSON.parse(read("design/copy.en.json")) as never, JSON.parse(read("src/lib/i18n/copy.additions.en.json")) as never);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return (key) => {
    const value = keys.get(key);
    if (value === undefined) throw new Error(`Copy: ${key} is missing.`);
    // Shown without a formatter, so a placeholder or plural would reach the screen as written.
    if (value.includes("{")) throw new Error(`Copy: ${key} must be plain text.`);
    return value;
  };
}

/** The custom properties of one block of tokens.css. */
function block(css: string, selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`tokens.css has no ${selector} block.`);
  const body = css.slice(start, css.indexOf("\n}", start));
  return new Map([...body.matchAll(/(--cf-[a-z0-9-]+):\s*([^;]+);/g)].map((match) => [match[1] ?? "", (match[2] ?? "").trim()]));
}

/** Token values by name, with every reference resolved: the app's style sheet may be the file that did not load. */
export function tokenValues(theme: "light" | "dark"): (name: string) => string {
  const css = read("src/styles/tokens.css");
  const values = new Map([...block(css, ":root"), ...(theme === "dark" ? block(css, '[data-theme="dark"]') : [])]);
  const resolve = (name: string): string => {
    const value = values.get(`--cf-${name}`);
    if (value === undefined) throw new Error(`Token --cf-${name} is missing.`);
    return value.replace(/var\(--cf-([a-z0-9-]+)\)/g, (_, other: string) => resolve(other));
  };
  return resolve;
}

export function bootCss(): string {
  const t = tokenValues("light");
  const colors = (v: (name: string) => string, root: string) => [
    `${root} body{background:${v("color-bg-app")}}`,
    `${root} #coffer-boot{color:${v("color-text-default")}}`,
    `${root} #coffer-boot p:last-child{color:${v("color-text-muted")}}`,
    `${root} #coffer-boot button{background:${v("color-accent-default")};color:${v("color-text-on-accent")}}`,
    `${root} #coffer-boot button:hover{background:${v("color-accent-hover")}}`,
    `${root} #coffer-boot button:active{background:${v("color-accent-active")}}`,
    `${root} #coffer-boot button:focus-visible{outline:${v("border-width-focus")} solid ${v("color-border-focus")};outline-offset:${v("space-0-5")}}`,
  ];
  return [
    "body{margin:0}",
    `#coffer-boot{box-sizing:border-box;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:${t("space-4")};min-height:100vh;max-width:${t("size-details-width")};margin:0 auto;padding:${t("space-6")};font-family:${t("font-sans")};font-size:${t("font-size-base")};line-height:${t("line-height-base")}}`,
    `#coffer-boot div{display:flex;flex-direction:column;gap:${t("space-2")}}`,
    "#coffer-boot h1,#coffer-boot p{margin:0}",
    `#coffer-boot h1{font-size:${t("font-size-xl")};line-height:${t("line-height-xl")};font-weight:${t("font-weight-semibold")}}`,
    `#coffer-boot button{min-height:${t("size-touch-min")};padding:0 ${t("space-5")};border:0;border-radius:${t("radius-sm")};font:inherit;font-weight:${t("font-weight-semibold")};cursor:pointer}`,
    ...colors(t, ':root'),
    ...colors(tokenValues("dark"), '[data-theme="dark"]'),
  ].join("");
}

export function renderThemeInit(): string {
  const t = bootCopy();
  const copy = { title: t("boot.title"), body: t("boot.body"), reload: t("boot.reload"), help: t("boot.help") };
  const script = read("scripts/boot/theme-init.template.js").replace("__BOOT_COPY__", () => JSON.stringify(copy)).replace("__BOOT_CSS__", () => JSON.stringify(bootCss()));
  return `// Generated from scripts/boot/ by \`pnpm deploy:build\`. Do not edit by hand.\n${script}`;
}

const escape = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The 404 page. Its presence is what stops Cloudflare Pages from answering every unknown address with the app. It has no
 * script and no style of its own, so the policy has nothing to allow. `head` is the policy for a host that sends none.
 */
export function renderNotFound(base: string, head: readonly string[] = []): string {
  const t = bootCopy();
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    ${head.map((tag) => `${tag}\n    `).join("")}<meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>${escape(t("boot.notFound.title"))}</title>
  </head>
  <body>
    <main>
      <h1>${escape(t("boot.notFound.title"))}</h1>
      <p><a href="${base}">${escape(t("boot.notFound.link"))}</a></p>
    </main>
  </body>
</html>
`;
}

/** The body of a missing file under assets/: text, so that nothing can take it for the app or a page. */
export const MISSING_ASSET = "Not found\n";
