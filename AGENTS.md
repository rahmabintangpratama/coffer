# Coffer: agent instructions

Coffer is a browser-only, mobile-first file manager for S3-compatible object storage. It is a static site. The browser signs S3 requests with keys the user enters and talks directly to the provider.

**Hard constraints (never change without an ADR):**
- No backend, no database, no accounts, no server-side search, no sync client.
- Keys never leave the browser except as SigV4-signed requests to the user's own provider endpoint.
- Static hosting on any static host; Cloudflare Pages is the reference target ([ADR-010](docs/adr/ADR-010-deploy-portability.md)). No Functions, no secrets in config.

Status: version 0.2.0. See [CHANGELOG.md](CHANGELOG.md) and [docs/product-brief.md](docs/product-brief.md).

## Where things are

| Path | What it holds |
|---|---|
| `design/` | Approved UX, tokens, copy, types, provider presets, security design. **Read-only source of truth.** |
| `docs/` | Product brief, product spec (FR/NFR), technical spec, ADRs, open questions. |
| `src/` | Application code. Layers and rules in `src/AGENTS.md`. |
| `src/app/` | Router, providers, app shell. |
| `src/components/` | shadcn/Radix base components, token-styled. |
| `src/features/` | One folder per feature area. |
| `src/lib/s3/` | S3 client factory, operations, errors, presigning. |
| `src/lib/storage/` | Vault, operation journal, upload state, IndexedDB. |
| `src/lib/providers/` | Provider preset loading, templating, paste detection. |
| `src/lib/i18n/` | Copy loader and ICU formatting. |
| `src/styles/` | Generated token CSS and Tailwind mapping. |
| `scripts/` | Build tooling, including the token generator (`scripts/tokens/`). |
| `public/` | `_headers` (CSP, generated), self-hosted fonts and a few static assets. |
| `deploy/` | `headers.json`, the one source of the response headers, and the generated nginx and Caddy files (ADR-010). |
| `tests/` | Integration, e2e and shared fixtures. |

**Read order for docs:** [product-brief](docs/product-brief.md), then [product-spec](docs/product-spec.md), then [technical-spec](docs/technical-spec.md), then [implementation-plan](docs/implementation-plan.md) (milestones, exit checks), then [open-questions](docs/open-questions.md). ADRs are in [docs/adr/](docs/adr/). Start from [design/HANDOFF.md](design/HANDOFF.md) for design.

Each directory with an `AGENTS.md` has a `CLAUDE.md` that imports it. Nested files add only directory-specific rules; do not repeat this file in them.

## Commands

Package manager: **pnpm** 12 with Node 22 only (`engines` is `>=22 <23` and `engine-strict` is on, so pnpm refuses other Node versions; run `nvm use` or `fnm use` to read `.nvmrc`; enable pnpm with `corepack enable`). Every command below exists. Update this table in the same change that adds or renames a script. CI (`.github/workflows/ci.yml`) runs them on every push and pull request.

| Task | Command |
|---|---|
| Install | `pnpm install --frozen-lockfile` |
| Dev server | `pnpm dev` |
| Build | `pnpm build` |
| Typecheck | `pnpm typecheck` |
| Lint | `pnpm lint` |
| Unit and component tests | `pnpm test` |
| Every local gate in order (typecheck, lint, copy keys, token CSS, unit tests), stopping at the first failure | `pnpm gates` |
| Before every push: the gates, the e2e specs the diff touches plus `layout-shift.spec.ts` in Chromium at 375 and 1440, then Lighthouse; add specs your source change affects as arguments (needs Docker; the pre-push hook runs it) | `pnpm prepush [spec ...]` |
| Integration tests (needs the S3 fixture) | `pnpm test:integration` |
| End-to-end tests (install browsers once: `pnpm exec playwright install chromium webkit`; the connection-test spec needs the S3 fixture running) | `pnpm test:e2e` |
| Start the local S3 fixture (RustFS) | `docker compose -f tests/integration/docker-compose.yml up -d --wait` |
| Generate token CSS from `design/tokens.json` | `pnpm tokens:build` |
| Check generated CSS matches committed files | `pnpm tokens:check` |
| Check copy keys used in code exist | `pnpm copy:check` |
| Print what every provider preset resolves to | `pnpm demo:presets` |
| Print the connection test steps in a real browser (needs the S3 fixture) | `pnpm demo:connection-test` |
| Check `public/_headers` and `dist/_headers` against the spec | `pnpm headers:check` |
| Preview the built site | `pnpm preview` |
| Lint a commit message range | `pnpm commitlint --from <sha> --to <sha>` |
| Install the git hooks (runs by itself after `pnpm install`) | `pnpm prepare` |
| Check the bundle budgets and that the lazy libraries (pdf.js, Markdown, DOMPurify) are outside the initial bundle, and the entry limit of 90 KiB (after `pnpm build`; the first-screen total is in `tests/e2e/first-load.spec.ts`) | `pnpm size:check` |
| Break the initial bundle down by package and folder (writes `bundle-stats.json`, which is ignored) | `pnpm size:analyze` |
| Check that `dist/` holds only the C-22 allowlist, `index.html`, the 404 pages and hashed `assets/` (after `pnpm build`) | `pnpm dist:check` |
| Check a live deployment on any host against the header spec (give the path of a subpath deployment) | `pnpm headers:check --url <deployed-url>` |
| Write the host configurations from `deploy/headers.json`, and `public/theme-init.js` from `scripts/boot/` | `pnpm deploy:build` |
| Check the committed host configurations and the boot script match their sources, and keep the opener policy | `pnpm deploy:check` |
| Header and app specs against `dist/` behind nginx, Caddy or a header-less server (`COFFER_DEPLOY_HOST`, `COFFER_BASE`; needs Docker and the S3 fixture) | `pnpm test:deploy` |
| Lighthouse (mobile profile) on Welcome, Unlock and Files against the budgets in `scripts/lighthouse/budgets.ts`; builds and serves `dist/` itself on port 4173 with gzip; needs the S3 fixture and Chromium | `pnpm lighthouse` |
| Write `docs/contrast-report.md` from the real-browser contrast run (run `tests/e2e/contrast.spec.ts` in each engine first) | `pnpm contrast:report` |

## Conventions

- TypeScript `strict`. No `any` without a comment saying why. No non-null assertions on external data.
- Names match `design/`: component names from `components.md`, token names from `tokens.json`, copy keys from `copy.en.json`, type names from `src/lib/types.ts` (the canonical contract; its origin is `design/types.ts`).
- **No hard-coded UI strings.** Use `copy.en.json` keys. Missing keys go in `src/lib/i18n/copy.additions.en.json` and are listed in [docs/open-questions.md](docs/open-questions.md) (C-15); CI fails on a missing key.
- **No hard-coded colors or sizes.** Use tokens (Tailwind utilities from `design/tailwind.css` or `var(--cf-*)`).
- Mobile first. Layout uses container queries on `.cf-root`, never viewport media queries.
- One component, one job. Prefer the platform (Web Crypto, `fetch`, `Intl`) over a new dependency.
- Errors are typed (`AppError`), never raw SDK errors. Comments explain why, not what.
- Reference requirements by ID (`FR-36`, `AC-36.1`, `ADR-004`) in tests and PR descriptions.

## Security rules (non-negotiable)

- Never log, display, store unencrypted or put in a URL: access keys, secret keys, session tokens, passphrases, derived keys or presigned URLs. The one exception is the Share link dialog, which shows the link it just made, once, from component state (FR-60, D-46).
- Never render bucket data (names, contents, metadata) as HTML. HTML is shown as source, SVG as `<img>`, Markdown sanitized.
- No third-party scripts, fonts, analytics, CDNs or error-reporting SDKs. Self-host fonts.
- Change headers only in `deploy/headers.json`, then `pnpm deploy:build`. Keep the CSP valid; do not add inline scripts, `unsafe-eval` or new origins to loosen it.
- Treat all file names and file contents as untrusted input.
- Tests and fixtures never use real cloud credentials.
- New storage locations must be added to "Forget this device" and its inventory test in the same change.

## Workflow

1. Read the relevant spec section ([product-spec](docs/product-spec.md) FR and AC, [technical-spec](docs/technical-spec.md)) and the linked `design/` screens before coding.
2. Make small changes, each with tests that cite the AC IDs they cover.
3. Update docs when behavior changes: spec, ADR (if a decision changes) and this file's commands.
4. **Never edit `design/`.** If the design is wrong, missing or conflicting, add an entry to [docs/open-questions.md](docs/open-questions.md) and follow the recommended default until it is answered.
5. Do not guess provider behavior; add it to the compatibility matrix as a manual check.

## Working efficiently

- CI is the source of truth for the full gate set. Do not re-run all gates in a clean clone locally.
- Locally, run only what the change touches: affected unit tests (`vitest related` or `--changed`) and every e2e spec affected by the change, in one browser at one viewport, before pushing. Changing a shared component, menu or copy means its consumers' specs are affected (a new menu item affects every spec that opens that menu).
- **Never run the full e2e suite locally.** Run only affected specs in Chromium at 375 by default. The full suite and the browser matrix run in CI only.
- Exception: a new or changed test for UI that differs between mobile and desktop (navigation, menus, app bar, search, dialogs and sheets) runs locally at **375 and 1440** before pushing.
- **Before every push: `pnpm prepush`.** The pre-push hook runs it; never bypass it. It selects only the specs the diff touches. A change in `src/` or in a shared test file (helpers, fixtures, configuration) selects nothing by itself: name the affected specs, `pnpm prepush tests/e2e/<name>.spec.ts`, or run them directly before pushing. Do not run it by hand again right before a push that runs it.
- A change to layout, CSP-relevant code or focus also runs its specs in WebKit (`--project=webkit-375 --project=webkit-1440`). Firefox does not start on the maintainer's Mac.
- After pushing, wait for CI with this procedure, once per push, and never poll in loops:
  1. Get the run ID of the exact commit: `gh run list --commit <sha> --limit 1 --json databaseId -q '.[0].databaseId'`. The run can take a few seconds to appear; repeat only that command until it prints an ID.
  2. `gh run watch <id> --exit-status`. A non-zero exit means stop and diagnose (`gh run view <id> --log-failed`); do not start the next piece of work on a red run.
  3. Read the flaky list in the run summary (the `e2e-report` job). A flaky test is a finding to fix or to record, not noise.
- Do not re-verify deterministic outputs (scripts, generators, CI results). Verify only judgment claims from subagents.
- Prove a test meaningful (it fails without the feature) only for a new kind of test, not for every test.
- Record a D-entry only for decisions that change behavior, scope or contracts. Small implementation choices go in commit messages.
- Run docs-checker once per milestone, not per commit.
- Reports are short: CI run link, deviations, decisions needed, blockers. No tables of passing commands.
- **Every report after a push states what was run locally and what was not, and why** (`pnpm prepush` prints the list). CI is the first run of those jobs, and the report says so.

## Quality gates

A gate is lint, typecheck, test, e2e, build or the size check.

- Run local gates only with `pnpm gates` or as single commands, one per invocation. Never chain them by hand with `;` or pipes (for example `| tail`): both hide a failing exit code.
- Inside `package.json` scripts and hooks, join steps whose failure must stop the work with `&&`.
- Check the exit code before committing or pushing.
- A gate whose failure was hidden counts as a failed gate: fix it and run it again.
- Show that every new guard, check script or CI gate fails on a known-bad input before committing it, and name that input in the commit body.

## Git

- Use Conventional Commits: `type(scope): subject` with `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore` or `revert`; imperative, lowercase start, no trailing period, header at most 72 characters; the body explains why.
- A `commit-msg` hook (lefthook, installed by `pnpm install`) runs commitlint, and CI lints every commit in the pushed range. A `pre-push` hook runs `pnpm prepush`. Never bypass the hooks (`--no-verify`).
- **Do not add a `Co-Authored-By` trailer or any other attribution** (tool or author credit lines) to commits.
- **Every commit must be signed** (SSH signing is configured for the maintainer). Never disable signing: no `-c commit.gpgsign=false`, no `--no-gpg-sign`. If signing fails, stop and tell the maintainer.
- Before the first commit of a session, check that `ssh-add -l` lists the signing key; if not, stop and ask.
- **Before any history rewrite** (a rebase, an amend of more than the last commit, `filter-branch` or the like) create a backup branch named `backup/<YYYY-MM-DD>-<purpose>`. Delete it only after the result is verified (log, signatures, a diff against the backup). Never run `git reset --hard` without such a backup. Rewrite only commits that were never pushed.
- Optional, for a push whose pre-push hook runs for several minutes: GitHub may close the idle SSH connection after the hook has passed (`Connection to github.com closed by remote host`). Push that once with a keepalive, `GIT_SSH_COMMAND="ssh -o ServerAliveInterval=20 -o ServerAliveCountMax=60" git push`. The hook still runs. Do not change the git configuration or `~/.ssh/config` for it.
- Commit and push only when asked. Keep each commit to one logical change.
- **Never trigger a deployment** (a Deploy Hook, a dashboard or API deploy, or a deploy workflow such as `pages.yml`), and **never ask for the Deploy Hook URL**. The maintainer deploys by hand ([deploy guide](docs/deploy/cloudflare-pages.md) section 3).
- Tests are committed together with or after the code they test, never before it, so every commit builds and passes.
- Review `.gitignore` before committing. It must keep covering `node_modules/`, `dist/`, `coverage/`, `playwright-report/`, `test-results/`, `.vite/`, `*.log`, `.DS_Store`, `.env` and `.env.*` (except `.env.example`), `*.local`, `.claude/settings.local.json`, `.idea/` and `.vscode/` (except shared settings).
- Never commit secrets, real credentials or local settings files.

## Definition of done

- `pnpm typecheck`, lint and all test layers pass.
- Accessibility checks pass (axe, keyboard path, focus, 44 px targets on mobile).
- All states are covered: empty, loading, partial, error, success.
- Every string uses an existing copy key; every style uses tokens.
- Layout verified at 375, 768 and 1440 and in light and dark.
- Docs updated; open questions recorded for anything undecided.

## Before any release

- Run the antislop rules for UI and copy work (`antislop`, `antislop-ui`, `antislop-copywriting`, `antislop-human`).
- Run the Cloudflare `security-audit` skill on the codebase (full audit mode) and resolve or record every finding.
- Run the real-browser contrast pass and the provider compatibility matrix ([technical-spec](docs/technical-spec.md) sections 15.5 and 15.7).
- Run `pnpm headers:check --url <deployed-url>` against the live deployment ([deploy guides](docs/deploy/README.md)).
