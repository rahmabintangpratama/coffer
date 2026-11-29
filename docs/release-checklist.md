# Release checklist for Coffer 0.1.0

- **Purpose:** every release-gate item for 0.1.0, with its status and where the evidence is, so the owner can see what is done by machine, what waits for them, and sign off.
- **Status:** Signed off for 0.1.0 with the gaps of section 3 accepted by the owner. G-1 failed on one header at sign-off and was closed on 2026-11-29.
- **Last updated:** 2026-11-29
- **Source files in `design/`:** none
- **Related:** [technical-spec.md](technical-spec.md) section 16 (release gate), [implementation-plan.md](implementation-plan.md) (M10), [manual-test-plan.md](manual-test-plan.md), [deploy/cloudflare-pages.md](deploy/cloudflare-pages.md), [security-audit-0.1.0.md](security-audit-0.1.0.md), [security-audit-0.1.0-delta.md](security-audit-0.1.0-delta.md), [contrast-report.md](contrast-report.md), [../CHANGELOG.md](../CHANGELOG.md), [release-notes-0.1.0.md](release-notes-0.1.0.md)

**Status words:** Done (a machine checked it and the evidence is linked), Owner (needs your account, device or decision, still open), Accepted gap (not done; the owner releases without it), Open (a known gap, with the entry that tracks it).

**CI evidence:** [run 46202047011](https://github.com/rahmabintangpratama/coffer/actions/runs/46202047011) (commit `e5677e9`, the last full run before the release commits): all jobs green, 1891 tests passed, 0 flaky, 0 failed. 253 were skipped by design:

| Reason | Tests | What |
|---|---|---|
| Viewport only | 153 | UI that exists at some widths, or checks that need one width. |
| Engine only | 60 | Chromium features, and checks that are the same in every engine. The onboarding keyboard and WebM video tests also skip Firefox ([issue #2](https://github.com/rahmabintangpratama/coffer/issues/2)). |
| Run by another job | 32 | `deploy.spec.ts` runs in the `deploy-hosts` jobs behind nginx, Caddy and a header-less server. |
| On request | 8 | The 500 MB upload (D-37). Run for this release on 2026-11-29 in `chromium-1440` against the fixture: passed. |
| Quarantined | 0 | None. |

## 1. The release gate (technical-spec 16)

| # | Gate | Status | Evidence |
|---|---|---|---|
| G-1 | Headers verified on the deployment | Done (closed after sign-off) | At sign-off, `pnpm headers:check --url <deployed-url>` against the live custom domain exited 1: `/theme-init.js: Cache-Control is "max-age=14400", expected "no-cache".` The cause was the zone's Browser Cache TTL of four hours; the owner set it to "Respect Existing Headers". On 2026-11-29 the same command against the custom domain and against the production `pages.dev` address printed `OK (headers match the spec on every path checked)`, exit 0 ([0.1.1 delta audit](security-audit-0.1.1-delta.md) section 5). To be run again after the 0.1.1 deploy. |
| G-2 | Bundle budgets met | Done | `pnpm size:check` and `tests/e2e/first-load.spec.ts` in CI. Entry 83.5 of 90 KiB gzip; first screen 104.5 KiB (Welcome) and 110.1 KiB (Unlock) of 120 KiB. |
| G-3 | Security audit done | Done, with checks for the owner | [security-audit-0.1.0.md](security-audit-0.1.0.md) and, for everything changed since, [security-audit-0.1.0-delta.md](security-audit-0.1.0-delta.md) and [security-audit-0.1.1-delta.md](security-audit-0.1.1-delta.md): no critical, high or medium finding; the confirmed ones are fixed or recorded with a reason. S-4, S-5, S-9, S-11, SD-5 and SD-7 need a provider or browser check. Both audits read the source without executing it for the review. `pnpm audit --prod` is clean. |
| G-4 | Provider compatibility matrix run | Accepted gap | Verified only on Cloudflare R2 (owner) and the RustFS fixture (CI). The matrix of [manual-test-plan.md](manual-test-plan.md) section B is not filled in. |
| G-5 | Manual accessibility pass | Accepted gap | VoiceOver (macOS and iOS) and NVDA passes not done. axe and keyboard runs are automated (H-1, H-2). |
| G-6 | Real-iPhone Safari pass | Accepted gap | Not done: no iPhone. Section E1 is open. |
| G-7 | `LICENSE` (MIT) present | Done | [../LICENSE](../LICENSE). |
| G-8 | Version `0.1.0` and its notes | Done | `package.json`, shown on About (`tests/e2e/settings.spec.ts`), [../CHANGELOG.md](../CHANGELOG.md), [release-notes-0.1.0.md](release-notes-0.1.0.md). |

Also checked: repeated reloads in Safari on macOS ([manual-test-plan.md](manual-test-plan.md) D4-1, owner, 2026-11-29): macOS 27.2.1, Safari 27.2 (22625.2.8.11.9), 30 reloads, 0 stalls. D4-2 (private windows) and D4-3 (iPhone) are not done; both are accepted gaps.

## 2. M10 hardening items ([implementation-plan.md](implementation-plan.md))

| # | Item | Status | Evidence |
|---|---|---|---|
| H-1 | axe on every screen and state at 375, 768 and 1440, both themes | Done in all three engines | `tests/e2e/a11y.spec.ts` (routes, sheets) and `tests/e2e/a11y-states.spec.ts` (onboarding failures, every dialog, menu and sheet, Trash, Settings, switcher, lock screens, read-only). Zero serious or critical violations. Every rule runs in every engine with no screen skipped; Firefox uses axe-core 4.12.1, pinned because 4.13.0 and later crash its content process ([issue #1](https://github.com/rahmabintangpratama/coffer/issues/1), [D-52](open-questions.md#decisions-made-on-the-owners-behalf)). The pass found and fixed muted text on a hovered selected row (D-50). |
| H-2 | Keyboard-only run of every flow with a keyboard path | Done in all three engines | `tests/e2e/keyboard.spec.ts`: Files, selection and preview, menus and dialogs, Move, Share, Trash, New and upload, Settings and Unlock, Forget, skip link. Found and fixed: dialog fields did not take focus, and closing the Details panel at 1024 px and up dropped focus (D-50). |
| H-3 | Real-browser contrast check (technical-spec 15.7), danger-tonal re-checked | Done in all three engines | [contrast-report.md](contrast-report.md), made again from the results of [run 46202047011](https://github.com/rahmabintangpratama/coffer/actions/runs/46202047011): 254 pairs in Chromium, WebKit and Firefox, none below the design's threshold except documented deviations. |
| H-4 | CSP: zero violations and zero console errors in the whole suite | Done in all three engines | The guard in `tests/e2e/test.ts` fails any test on a console error, uncaught error or CSP violation, under the real `_headers`. It found one real problem (WebKit blob revoke, fixed) and the tests that block requests on purpose now say so (`expectConsole`). Closes the C-31 verification task. |
| H-5 | Full WebKit suite | Done, all three widths in CI | CI matrix `webkit-375`, `webkit-768`, `webkit-1440`. |
| H-6 | Firefox in the browser list (C-29) | Done in CI | `firefox-375` and `firefox-1440` in the CI matrix, both green. Playwright's Firefox does not start on the maintainer's macOS (D-50), so Firefox runs in CI or in the Playwright Linux image. |
| H-7 | Stability: whole suite three times in Chromium and WebKit at two workers | Done at M10, not repeated | At M10, `--repeat-each=3 --workers=2` on all six Chromium and WebKit projects, each cause of a failure fixed. Since then every push runs the whole suite once; [run 46202047011](https://github.com/rahmabintangpratama/coffer/actions/runs/46202047011) had no flaky test. The [flaky list](open-questions.md#tracked-flaky-tests) still holds three entries that were not read, and three of the WebKit page-load stall that stay until ten clean runs (C-67). |
| H-8 | Performance: Lighthouse CI and bundle-size check against technical-spec 14 | Done | The `lighthouse` CI job (mobile profile, production build, gzip, real `_headers`) and `pnpm size:check`, green in [run 46202047011](https://github.com/rahmabintangpratama/coffer/actions/runs/46202047011). |
| H-9 | Local Network Access checks in Chrome stable, Edge, Safari and Firefox | Accepted gap | Not checked by hand ([manual-test-plan.md](manual-test-plan.md) section D). The Chromium behaviour is covered by `tests/e2e/local-network.spec.ts`; the manual part of OQ-35 and OQ-36 stays open. |
| H-10 | Provider compatibility matrix for the Popular presets and custom | Accepted gap | As G-4. |
| H-11 | Temporary credentials (AWS STS, R2) | Accepted gap | Not checked with real credentials ([manual-test-plan.md](manual-test-plan.md) section C). |
| H-12 | antislop over UI and copy | Done at M10 | Later copy was checked only mechanically (the additions file: no em dash or buzzword). |
| H-13 | Documentation updated; `LICENSE` present | Done | README, [deploy guide](deploy/cloudflare-pages.md), [manual test plan](manual-test-plan.md), this file. |

## 3. Known gaps carried into 0.1.0

| Gap | Where it is tracked | Decision |
|---|---|---|
| Providers verified only on Cloudflare R2 and the RustFS fixture (G-4, H-10) | [manual-test-plan.md](manual-test-plan.md) section B | Accepted by the owner |
| No VoiceOver or NVDA pass (G-5) | [manual-test-plan.md](manual-test-plan.md) section F | Accepted by the owner |
| No real-iPhone Safari pass, D4-3 included (G-6) | [manual-test-plan.md](manual-test-plan.md) sections E1 and D4 | Accepted by the owner |
| Local Network Access by hand (H-9) and temporary credentials (H-11) not checked | [manual-test-plan.md](manual-test-plan.md) sections C and D | Accepted by the owner |
| Reloads in Safari private windows not checked (D4-2) | [manual-test-plan.md](manual-test-plan.md) D4 | Accepted by the owner |
| Security leads that need a provider or browser (S-4, S-5, S-9, S-11, SD-5, SD-7) | [security-audit-0.1.0.md](security-audit-0.1.0.md) section 4, [delta](security-audit-0.1.0-delta.md) section 4 | Open, owner |
| Firefox has no local run on the maintainer's macOS, and its axe checks use a pinned older axe-core (4.12.1), so rules added later are not run there | [D-52](open-questions.md#decisions-made-on-the-owners-behalf) and [issue #1](https://github.com/rahmabintangpratama/coffer/issues/1) | Remove the pin when a newer axe-core or Playwright Firefox runs clean; Chromium and WebKit run the newer rules |

[OQ-37](open-questions.md) (what "Remove connection" leaves behind), listed here before, is closed by C-55.

## 4. Post-release backlog

| Item | Tracked in |
|---|---|
| 0.2.1: handle `vite:preloadError`. A lazy chunk that is gone after a deployment fails without a word. Show one line, "A new version is available. Reload", with the button (not built; owner, 2026-11-30) | [ADR-012](adr/ADR-012-no-spa-fallback.md) |
| SE-1: a different file with the same name, size and modified time can be continued into a corrupted object. The owner chooses a mitigation | [0.2.0 delta audit](security-audit-0.2.0-delta.md) section 4 |
| SD-5: the links sign `no-store` since 0.1.2. R2 verified live for an image preview; R2 video and audio seek, Amazon S3 and the other presets are not tested | [manual-test-plan.md](manual-test-plan.md) section B, core-19 |
| SD-7: the edit form changed in 0.1.2 (AC-3.11); check in real browsers that no password manager fills it | [delta audit](security-audit-0.1.0-delta.md) section 4 |
| Run the onboarding keyboard and WebM video tests in Firefox, or say why not | [issue #2](https://github.com/rahmabintangpratama/coffer/issues/2) |

## 5. Sign-off

| Role | Name | Date | Notes |
|---|---|---|---|
| Owner | Maintainer | 2026-11-29 | Signed off with the accepted gaps G-4, G-5, G-6, H-9, H-11 and D4-2. G-1 failed on `/theme-init.js` and stays open. |

After sign-off: G-1 was closed on 2026-11-29 (section 1).
