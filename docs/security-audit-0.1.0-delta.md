# Security audit for Coffer 0.1.0: changes since the M10 audit

- **Purpose:** the focused review of everything that changed after the [M10 audit](security-audit-0.1.0.md), before the tag `v0.1.0`.
- **Status:** Draft (source review complete; findings fixed or recorded; two items need a check in real browsers or providers).
- **Last updated:** 2026-11-29
- **Source files in `design/`:** [SECURITY-DESIGN.md](../design/SECURITY-DESIGN.md) (read only)
- **Related:** [release-checklist.md](release-checklist.md), [technical-spec.md](technical-spec.md) section 11, [open-questions.md](open-questions.md)

## 1. How the review was run

- **Method:** the `security-audit` skill in focused (guidance) mode: one reviewer reading the source, no sub-agents, no JSON records or validators.
- **Range:** `git diff 41a83d2..e5677e9` (41a83d2 added the M10 report), without `design/` and `docs/`.
- **Priority areas:** Edit connection and credential handling, Forget scoping, deploy headers and generated configurations, the search cache, thumbnails and presigned URLs, autocomplete on credential fields, and the e2e-only `Cross-Origin-Opener-Policy` exception.
- **No target code was executed for the review:** no sandbox with the skill's controls was available, so every result comes from reading the source. The regression tests of the fixes ran afterwards in the normal unit-test environment; each failed before its fix.
- **Not read in depth:** the Starred and Recent screens, the storage usage arithmetic, the Trash view model, the shell and toast layout, the viewer's PDF fitting, test specs, and third-party code (`pnpm audit --prod` reports no known vulnerability).
- **Coverage:** one pass over a large range. It is not exhaustive.

## 2. Summary

| ID | Title | Result | Severity |
|---|---|---|---|
| SD-1 | A lock during the save of an edited connection was undone on screen | Fixed | Low |
| SD-2 | The thumbnail request let the browser cache the signed link and the picture | Fixed | Low |
| SD-3 | A thumbnail finished after a lock stayed in memory | Fixed | Low |
| SD-4 | A storage usage scan wrote folder names back after a lock | Fixed | Low |
| SD-5 | The viewer's media elements and downloads leave caching to the provider | Changed in 0.1.2: the links ask for `no-store` (C-75); provider checks in [manual-test-plan.md](manual-test-plan.md) section B | none yet |
| SD-6 | Password managers are offered the keys when connecting | Accepted by design | n/a |
| SD-7 | Edit connection relies on the browser honouring `autocomplete` | Changed in 0.1.2: key fields renamed and emptied on a new server (AC-3.11); no browser check yet | none yet |
| SD-8 | The Supabase project ref is treated as a key | Recorded | Informational |
| SD-9 | Names of a removed or re-keyed connection stay in memory until a lock | Recorded | Informational |
| SD-10 | Two copies of Coffer on one origin share their data | Accepted (documented) | Informational |

No critical, high or medium finding.

## 3. Fixed findings

### SD-1: a lock during an edit save was undone on screen (low)

- **Boundary:** a lock (auto-lock, manual or another tab) versus work that started before it.
- **Result:** saving an edit with a new destination removes the old connection, which waits for transfers and calls the provider. A lock in that time showed the lock screen, then the finished save called `connect()`, which cleared the lock state. The app showed as open with no keys: requests failed, but locally stored names (Starred, Recent) and a notice with the connection's name were on screen again.
- **Fix:** `src/app/finish-edit.ts`: while locked, the edited connection is only noted as the one Unlock opens, and no notice is shown.
- **Test:** `src/app/finish-edit.test.ts`.

### SD-2: thumbnails were cacheable (low)

- **Boundary:** "presigned URLs and bucket data are never stored" versus the browser's HTTP cache.
- **Result:** `fetch` of the signed link used the default cache mode, so a provider response without `Cache-Control: no-store` could be written to disk, keyed by the signed URL, and outlive a lock and "Forget this device". Whether a given provider's response is stored depends on its headers.
- **Fix:** `cache: "no-store"` in `src/features/files/thumbnails.ts`.
- **Test:** `src/features/files/thumbnails-privacy.test.ts`.

### SD-3: a late thumbnail survived a lock (low)

- **Result:** a thumbnail being fetched when a lock cleared the cache still made a `blob:` URL afterwards, which stayed in memory until a reload.
- **Fix:** a picture that a lock overtook is revoked and dropped.
- **Test:** `src/features/files/thumbnails-privacy.test.ts`.

### SD-4: a usage scan restored folder names after a lock (low)

- **Result:** the lock cleared the scan results, then the lock screen cancelled the running scan, whose error path stored the partial result, folder names included, again. It showed after the next unlock.
- **Fix:** a scan that a lock overtook writes nothing more (`src/features/storage/useUsageScan.ts`).
- **Test:** `src/features/storage/useUsageScan.test.ts`.

## 4. Needs validation

Both are in the [post-release backlog](release-checklist.md#4-post-release-backlog).

| ID | Question and reason it is not fixed | Check | Smallest fix if confirmed |
|---|---|---|---|
| SD-5 | `<img>`, `<video>`, `<audio>` and download links load signed URLs without a say over caching (present since the viewer, before this range). Do real providers answer with headers that let the browser keep them on disk? Not changed: the fix is a signed response override, and provider support must not be guessed. | In the provider matrix, read `Cache-Control` of a preview response, or look at the disk cache after Forget. | Sign `ResponseCacheControl: "no-store"` in `presignView` and `presignDownload`. |
| SD-7 | An edit marks the key fields `off` or `new-password` so a password manager does not fill one server's keys into a form for another (C-58). Browsers may ignore these values. | In Chrome, Edge, Safari and Firefox with saved keys for the site: edit a connection, change the endpoint's server, see that no key field is filled. | Give the edit form field names that managers do not match, and clear key fields when the server changes. |

## 5. Recorded, not fixed

- **SD-6 (accepted).** When connecting, the access key ID is offered as a username and the secret as its password (commit `b19e44f`). A manager may then fill the keys saved for this site into a form for another provider. Submitting sends that access key ID and a signature, not the secret, to the server typed; the filled fields are visible first. A secret is saved in the manager only if the person accepts it. Reason: people keep keys in password managers, and refusing it pushes them to plain files.
- **SD-8 (informational).** The Supabase project ref doubles as the access key id in session mode, so it is dropped from saved form values: Edit asks for it again, and managers are offered it as a username. It is public (it is part of the endpoint). No disclosure; a usability fix can come later.
- **SD-9 (informational).** The cached search listing and the thumbnails of a removed connection stay in memory until a lock or reload. After an edit that keeps the destination but changes keys, a search can show the listing read with the old keys until it is read again. Same person, same tab, nothing stored. Reason: no boundary is crossed.
- **SD-10 (informational).** Two deployments of Coffer under different paths of one origin use the same database and `coffer:` keys, so Forget in one removes both. The shared-origin warning and the deploy guides say to give Coffer its own origin (C-61, C-62).
- **S-4** (redirects) now also covers the thumbnail request.

## 6. Reviewed and found sound

- **Edit connection.** Saved keys are read only when the new endpoint has the same scheme, host and port; a session token is kept only with an unchanged key pair; keys typed for a test are dropped when the flow ends; a failed save changes nothing; unfinished moves block a changed destination; Starred and Recent follow only to the same server and bucket. A change of path or bucket on the same server keeps the keys, as C-58 decides.
- **Key fields.** Saved form values hold no key; a lock clears the key fields and pasted text.
- **Forget and Remove.** Only Coffer's database, `coffer:` keys and caches, and the service worker of its own base are removed; Remove touches one connection's rows and transfers.
- **Headers and generated configurations.** The Content-Security-Policy is unchanged since the M10 audit. `deploy/headers.json` is the one source; `pnpm deploy:check` fails on drift and on a missing or weakened opener policy, and CI runs the header specs behind nginx and Caddy.
- **The opener-policy exception.** It is set only in `playwright.config.ts` through an option of the test server. The check above fails if a host configuration loses the header (C-67).
- **Search cache.** Memory only, scoped by connection and destination, dropped by Coffer's writes and by a lock.
- **Presigned URLs.** Thumbnails sign for 5 minutes, send no credentials and no referrer, decode only bytes that look like an image, and show them from `blob:` URLs.
- **CI and workflows.** New jobs have a read-only token and no secrets; actions are pinned by commit; the GitHub Pages workflow runs only by hand and only when the owner enables it; server logs hold static file requests only.

## 7. What the owner should do

1. Settle S-4, S-5, S-9, S-11 (M10) and SD-5 in the provider matrix.
2. Check SD-7 in the browsers.
