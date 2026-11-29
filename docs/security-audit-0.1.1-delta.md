# Security audit for Coffer 0.1.1: changes since 0.1.0

- **Purpose:** the review of everything that changed after the tag `v0.1.0` (d344adb), before the tag `v0.1.1`.
- **Status:** In progress.
- **Last updated:** 2026-11-29
- **Source files in `design/`:** [SECURITY-DESIGN.md](../design/SECURITY-DESIGN.md) (read only)
- **Related:** [release-checklist.md](release-checklist.md), [technical-spec.md](technical-spec.md) section 11, [the 0.1.0 delta audit](security-audit-0.1.0-delta.md), [open-questions.md](open-questions.md)

## 1. Plan

Range: `git diff d344adb..HEAD`. Method: the `security-audit` skill in focused (guidance) mode, one reviewer reading the source; every fix gets a test that fails before it.

| Area | Files | Risks looked for | Tests |
|---|---|---|---|
| A. Change passphrase | `lib/storage/vault.ts`, `crypto.ts`, `locks.ts`, `connection-store.ts`, `features/vault/*`, `app/lock.ts`, `SettingsScreen.tsx` | a half-applied change, a reused salt or IV, a weaker work factor, a write by another tab, a passphrase that stays somewhere, a removal by accident, a lock in the middle | a failure injected at each step; component tests; `polish.spec.ts` |
| B. Recent and Starred | `lib/storage/library.ts`, `connection-data.ts`, `db.ts`, `inventory.ts`, `features/library/*` | entries that come back, rows that outlive their connection, the cap | storage tests with two writers; `library.spec.ts`, `polish.spec.ts` |
| C. Prefetch and search | `lib/s3/prefetch.ts`, `inventory.ts`, `connection-client.ts`, `useBucketScan.ts`, `FilesScreen.tsx`, `ConnectedApp.tsx` | requests past the budget, requests on a key press, a listing while locked, another host, names or keys in notices | unit and component tests; `search-all.spec.ts` |
| D. Headers and deploy | `deploy/headers.json`, generated files, `scripts/headers/check.ts` | a cache rule that is missing on a host, a check that passes only because of the host's settings | `headers:check` tests; live checks |
| E. Backlog | SD-5, SD-7 | status only; no change without the owner | none |
