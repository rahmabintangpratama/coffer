# Deploy Coffer

- **Purpose:** choose a host, and know what each one keeps of Coffer's security headers.
- **Last updated:** 2026-11-29
- **Source files:** `deploy/headers.json`, `scripts/deploy/`, `playwright.deploy.config.ts`
- **Related:** [ADR-010](../adr/ADR-010-deploy-portability.md), [technical-spec.md](../technical-spec.md#112-response-headers), [release-checklist.md](../release-checklist.md)

Coffer is a static site: run `pnpm build` and serve `dist/`. There is no server code and no secret. Its protection depends on response headers, so pick a host that can send them. **Cloudflare Pages is the reference target.**

## Tiers

| Target | Tier | Configuration | Checked by this project |
|---|---|---|---|
| [Cloudflare Pages](cloudflare-pages.md) | Full, reference | `public/_headers` | The headers are checked against a local server in CI. The check against a live Pages address is a release step (G-1). |
| [nginx](nginx.md) | Full | `deploy/nginx/coffer.conf` | CI runs the header, CSP and app specs against this file in a pinned container, at the root and under a path. |
| [Caddy](caddy.md) | Full | `deploy/caddy/Caddyfile` | The same as nginx. |
| [Netlify](netlify.md) | Full, unverified | `public/_headers` | Not deployed. Written from Netlify's documented behaviour. |
| [Vercel](vercel.md) | Full, unverified | `vercel.json` | Not deployed. Written from Vercel's documented behaviour. |
| [GitHub Pages](github-pages.md) | **Degraded**, own origin only | `COFFER_TARGET=github-pages` | CI runs the build against a server that sends no headers. Not deployed. |

A host counts as full only after `pnpm headers:check --url <address>` passes against your deployment.

## The headers have one source

Edit `deploy/headers.json`, then run `pnpm deploy:build`. It writes the four files above. `pnpm deploy:check` fails in CI when one differs, and `pnpm headers:check` keeps its own list of required values, so loosening a header takes two edits.

## Serving under a path

Set `COFFER_BASE` when you build, for example `COFFER_BASE=/coffer/ pnpm build`. Routes stay in the URL fragment, so no rewrite rules are needed. For nginx and Caddy, render the matching configuration with `pnpm deploy:build --base /coffer/ --out out/` and put the files of `dist/` in a `coffer/` folder under the web root. A GitHub Pages project site uses a path too, which is not recommended. Hosting under a path on Cloudflare Pages, Netlify or Vercel is not covered: give Coffer an address of its own there.

**Give Coffer an origin of its own.** Browser storage, including saved connections, is shared by everything on one origin (scheme, host and port), whatever the path. Another app on the same origin can read the encrypted records and can run code that reaches them while Coffer is open. Welcome and Unlock show a warning in that case. `Forget this device` removes only Coffer's own data ([C-61](../open-questions.md#owner-confirmed-decisions)); it does not protect that data from the other apps.

## For every target

- Add the address to the CORS rule of every bucket.
- Where the provider supports it, add a lifecycle rule to every bucket that aborts incomplete multipart uploads after 7 days ([below](#abort-unfinished-uploads)).
- Saved connections belong to one origin: moving the site means saving them again.
- Answer an address that is not a file with status 404, never with `index.html`, and let no cache keep that answer. Turn off any "single-page app" or rewrite-all setting.
- Serve it over HTTPS. Browsers allow plain `http` only for `localhost`, and the encryption Coffer uses needs a secure context.
- Turn off anything on the host that injects scripts or rewrites HTML (analytics, toolbars, minifiers). The policy blocks it and the console reports a violation.
- Do not build with `VITE_COFFER_LOAD_ALL_CAP` or `VITE_COFFER_AUTOLOCK_TEST_MS` set: they are test switches.

## Blank page after a deploy

If Coffer shows a blank page, or `Coffer didn’t start`, right after a deployment:

1. Reload while bypassing the cache: `Ctrl+Shift+R`, or `Cmd+Shift+R` on a Mac.
2. If that does not help, clear the browser's **cached files** (in Safari, **Develop**, **Empty Caches**) and reload. Do not clear cookies or site data, and do not use `Forget this device`: both remove saved connections.
3. Check the server: `pnpm headers:check --url <address>`. It fails if a missing asset is answered with a page or may be cached.

The cause this project has seen is a host that answered a missing file under `assets/` with the app's page, which the browser then kept for a year ([ADR-012](../adr/ADR-012-no-spa-fallback.md)). The build now ships the 404 files that prevent it.

## Abort unfinished uploads

Coffer uploads large files in parts. It aborts an upload you cancel or discard, and one paused for more than 7 days the next time you open that bucket. If the browser is closed and Coffer is never opened again, or its data is cleared, the parts stay at the provider and may be billed. A bucket lifecycle rule removes them. Coffer cannot set it: use your provider's console or command line.

In the S3 format the rule is:

```json
{
  "Rules": [
    {
      "ID": "abort-incomplete-uploads",
      "Status": "Enabled",
      "Filter": { "Prefix": "" },
      "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 7 }
    }
  ]
}
```

With the AWS CLI: `aws s3api put-bucket-lifecycle-configuration --bucket BUCKET --lifecycle-configuration file://lifecycle.json`. The command replaces every lifecycle rule the bucket has, so add this rule to the ones you already use.

- **Cloudflare R2** aborts incomplete multipart uploads 7 days after they start by default ([object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/), read on 2026-11-29). Check that the rule is still on your bucket.
- **Other providers:** not checked by this project. Some use their own rule format or have no such rule.

A rule shorter than 7 days removes uploads Coffer still offers to continue. Coffer then uploads the file again from the start and says so.
