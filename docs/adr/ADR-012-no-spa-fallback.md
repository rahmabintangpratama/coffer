# ADR-012: No SPA fallback, and a message when the app cannot start

- Status: Accepted
- Date: 2026-11-29
- Related: [ADR-010](ADR-010-deploy-portability.md) (amended by this ADR), AC-1.5, [technical-spec.md](../technical-spec.md#112-response-headers), [deploy guides](../deploy/README.md), [C-81, C-82](../open-questions.md#owner-confirmed-decisions), [OQ-47](../open-questions.md#oq-47-do-netlify-and-vercel-keep-a-404-for-an-asset-out-of-the-year-long-cache)

## Context

### The incident (2026-11-29)

After a deployment of 6e06986, a reload of the live site showed a blank white page. The owner found in the browser that its HTTP cache held the HTML page (1949 bytes, status 200) as the body of `/assets/index-<hash>.js` and `/assets/jsx-runtime-<hash>.js`. The server answered both addresses correctly by then, so the bad entries were local to that browser. A module script that is HTML does not run, and the app showed nothing at all.

### How Cloudflare Pages answers an address it has no file for

- The [serving pages](https://developers.cloudflare.com/pages/configuration/serving-pages/) page (read on 2026-11-29): "If Pages cannot find a static asset or a custom `404.html` for a request, it falls back to the root `index.html`." and "A top-level `404.html` disables the fallback because Pages always finds a custom 404 page for unmatched paths." The same section says to add a `404.html` to an asset folder to get a 404 for missing files there. So an unknown `/assets/*` address can be answered with the fallback. This project shipped no `404.html`.
- The same page does not state the headers of such an answer. Cloudflare's published asset server ([`handler.ts`](https://github.com/cloudflare/workers-sdk/blob/c7d8fe650e8203877a6a2afee03da08b94e9bd79/packages/pages-shared/asset-server/handler.ts), commit c7d8fe6, read on 2026-11-29) shows them: without a 404 page it serves `/index.html` as an ordinary asset (status 200), then applies the `_headers` rules that match the **asked** address. For `/assets/*` that is `public, max-age=31536000, immutable`. For a response with status 404 it removes `Cache-Control` and sets `no-store`. Whether the running service is that exact code is not something this project can check.
- The page also says assets are kept per data center and "can also disappear at any time", and the code keeps recently served files for a week as a grace period between deployments. Neither promises that a new file is available everywhere the moment a new page names it.

### Cause

The page of a new deployment named files that the answering server did not have yet; the fallback answered them with the page; the cache rule of `/assets/*` made the browser keep that answer for a year. The last two steps follow from the sources above. The first is the likely one and was not observed.

A second effect makes it last: a file whose content does not change keeps its name from release to release (`jsx-runtime` did), so a later deployment asks for the poisoned address again.

## Decision

1. **No fallback to the app on any host.** Coffer routes in the URL fragment, so no address but the real files needs an answer. The build writes `404.html` and `assets/404.html`. The first turns the Pages fallback off; the second, plain text, is what a missing script or style gets.
2. **A 404 is not kept.** `deploy/headers.json` gains `notFound` (`no-store`), written into the nginx and Caddy configurations. Pages does it by itself (above). `_headers` and `vercel.json` cannot name a status.
3. **Guards.** `pnpm headers:check --url` and the deploy-host specs ask for an asset that does not exist and fail unless it is a 404, not an HTML page and not kept. `pnpm dist:check` fails without either 404 file. The local test server answers as Pages does.
4. **Every file in `assets/` got a new name, once** (`ASSET_EPOCH` in `scripts/vite/asset-names.ts`, [C-82](../open-questions.md#owner-confirmed-decisions)), so that no address poisoned before this release is asked for again.
5. **A boot watchdog** in `/theme-init.js` (classic, `no-cache`). If nothing is inside `#root` after 8 seconds, or a module script fails to load, it shows a message, a `Reload` button and one line about the cache. It leaves as soon as the app mounts, makes no request and reads no storage.
6. **Its strings and values are generated.** It runs without the app, so it cannot use the copy loader or the style sheets. `scripts/boot/` takes the strings from the copy files (`boot.*`) and the values from the token CSS, and `pnpm deploy:check` fails when the committed script is stale. The style sheet is constructed in script, which the policy allows; the policy is unchanged.

## Consequences

- Any address that is not a file now answers 404, with a link to the app.
- Every visitor downloads all assets again after this release.
- `/theme-init.js` grows by about 1.6 KiB gzip.
- A slow connection can show the message before the app arrives; it goes when the app mounts.
- `Reload` is an ordinary reload. It does not repair a cache that already holds a bad entry under a current name; the line under the button says what does. **Owner decision, 2026-11-29:** it stays so. No request that goes past the cache is added.
- `/fonts/*` and `/icons/*` keep their names. A bad entry there costs a font or an icon, not the app.
- Netlify and Vercel are not deployed by this project, and what they send with a 404 under `/assets/*` is not verified ([OQ-47](../open-questions.md#oq-47-do-netlify-and-vercel-keep-a-404-for-an-asset-out-of-the-year-long-cache)).
- GitHub Pages sends its own cache lifetime and answers a missing asset with the top-level `404.html`.

## Alternatives considered

- **Drop `immutable` from `/assets/*`:** every load would revalidate every file, to cover a state that rule 1 removes.
- **A Pages Function or `_redirects` rule that answers 404:** Coffer ships no Functions ([ADR-001](ADR-001-no-backend.md)), and Pages redirects cannot set that status.
- **`Reload` that fetches each script again past the cache:** would repair a poisoned browser by itself, at the cost of requests from the failure screen. Rejected by the owner (2026-11-29): the screen makes none, and the cause is closed.
- **A fallback written in `index.html`:** needs an inline script or style, which the policy forbids.
