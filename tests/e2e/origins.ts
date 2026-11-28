// The origins the e2e servers (scripts/serve/dist-server.ts) listen on. Fixture buckets allow both in their CORS rule.

export const APP_ORIGIN = "http://127.0.0.1:4173";

/**
 * WebKit's own server: the same build and the same headers, except those named here. Playwright's WebKit sometimes never
 * shows a page served with Cross-Origin-Opener-Policy (C-67). Chromium and Firefox keep it, and so does every host:
 * `pnpm deploy:check` fails when a host configuration lacks it.
 */
export const WEBKIT_ORIGIN = "http://127.0.0.1:4174";
export const WEBKIT_OMITTED_HEADER = "Cross-Origin-Opener-Policy";
