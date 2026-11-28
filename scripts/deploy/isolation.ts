import { type HeaderConfig, TARGETS } from "./render.ts";

/**
 * Every host configuration keeps `Cross-Origin-Opener-Policy: same-origin` (C-67). The WebKit e2e server leaves it out
 * (tests/e2e/origins.ts); this fails if that exception, or any other, reaches deploy/headers.json or a file made from it.
 * Part of `pnpm deploy:check`.
 */
const NAME = "Cross-Origin-Opener-Policy";
const VALUE = "same-origin";
/** The header followed by its value, as `_headers`, nginx and Caddy, and vercel.json write it. */
const KEPT = /^cross-origin-opener-policy(?::\s*|\s+"|",\s*"value":\s*")same-origin(?![-\w])/i;

export function openerPolicyProblems(path: string, text: string): string[] {
  const live = text.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
  const mentions = [...live.matchAll(/cross-origin-opener-policy/gi)];
  if (mentions.length === 0) return [`${path}: ${NAME} is not set.`];
  return mentions.every((mention) => KEPT.test(live.slice(mention.index))) ? [] : [`${path}: ${NAME} is removed or changed.`];
}

/** `read` gives a committed file by repository path, or undefined when it is missing. */
export function isolationProblems(config: HeaderConfig, read: (path: string) => string | undefined): string[] {
  const source = config.headers[NAME] === VALUE ? [] : [`deploy/headers.json: ${NAME} must be "${VALUE}".`];
  return [
    ...source,
    ...Object.entries(TARGETS).flatMap(([path, render]) => {
      const file = read(path);
      if (file === undefined) return [`${path}: not found.`];
      // The subpath variants are not committed, so they are checked as rendered.
      const found = [...openerPolicyProblems(path, file), ...openerPolicyProblems(path, render(config, "/coffer/"))];
      return [...new Set(found)];
    }),
  ];
}
