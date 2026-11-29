# Security audit for Coffer 0.1.1: changes since 0.1.0

- **Purpose:** the review of everything that changed after the tag `v0.1.0` (d344adb), before the tag `v0.1.1`.
- **Status:** Draft (source review complete; findings fixed or recorded; two older items still need a check in real browsers or providers).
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

## 2. How the review was run

- **Source review only for the search for findings:** no sandbox with the skill's controls was available. The regression tests ran afterwards in the normal test environment; each fix has a test that failed before it.
- **Read in depth:** the files of the plan. **Not read in depth:** the navigation, app bar, loading and About changes of the range, and test specs. `pnpm audit --prod` reports no known vulnerability, and the range adds no dependency.
- **Coverage:** one pass. It is not exhaustive.

## 3. Summary

No critical, high or medium finding.

| ID | Title | Severity | Result |
|---|---|---|---|
| SE-1 | Removing the connection that blocks a passphrase change did not ask | Low | Fixed |
| SE-2 | Without Web Locks the passphrase change ran unprotected | Low | Fixed |
| SE-3 | Any decryption failure counted as a wrong passphrase | Low | Fixed |
| SE-4 | A passphrase change could lower the work factor | Informational | Fixed |
| SE-5 | Undo of Clear recent brought entries back after a removal or a later clear | Low | Fixed |
| SE-6 | Another tab kept a removed connection's keys and wrote its lists | Low | Fixed |
| SE-7 | Typing could read the bucket | Low | Fixed |
| SE-8 | Retries went past the five requests of a read ahead | Informational | Fixed |
| SE-9 | A transfer running in another tab can leave rows for a removed connection | Informational | Accepted |
| SE-10 | A lock that stops a passphrase change says nothing | Informational | Accepted |
| SE-11 | Downloading many search results asks for all of them at once | Informational | Accepted |
| SE-12 | Passphrases and keys cannot be wiped from memory | Informational | Accepted (documented) |
| SE-13 | Without Web Locks a save or unlock runs unprotected | Informational | Accepted |

## 4. Findings

### Fixed

| ID | File | Scenario | Fix and test |
|---|---|---|---|
| SE-1 | `features/vault/ChangePassphraseDialog.tsx` | One activation of `Remove this connection` deleted saved keys, transfers and lists, without the confirmation of AC-102.5. The button stood where `Change it` had been. | The confirmation lists what goes, `Cancel` has the focus, the second click of a double click does nothing. `ChangePassphraseDialog.test.tsx`, `polish.spec.ts`. |
| SE-2 | `lib/storage/vault.ts`, `locks.ts` | Without `navigator.locks`, another tab could save or unlock during the change. | Refused before anything is read; the button is off with the reason. `vault-change.test.ts`. |
| SE-3 | `lib/storage/crypto.ts`, `vault.ts` | A passing error while a record was opened named a healthy connection as unreadable and offered to remove it. A failed read-back said the typed passphrase was wrong. | Only a failed AES-GCM authentication counts; a read-back failure is a plain failure. `vault-change.test.ts`. |
| SE-4 | `lib/storage/vault.ts` | Records above 600,000 iterations (no released version writes them) would be sealed again at 600,000. | The highest of 600,000 and the replaced records. `vault-change.test.ts`. |
| SE-5 | `lib/storage/library.ts` | Clear recent, remove the connection (or clear again in another tab), then Undo: the rows came back. | A clear leaves a random token; Undo applies only while it is there; a removal deletes it. `library.test.ts`. |
| SE-6 | `app/removal.ts` | Remove a connection while another tab has it open: that tab still signed with its keys and recorded Recent and Starred rows for it. Removal existed in 0.1.0. | A removal locks the other tabs. `removal.test.ts`, `polish.spec.ts`. |
| SE-7 | `features/files/useBucketScan.ts`, `FilesScreen.tsx` | Typing over a cached listing older than five minutes read the whole bucket again, up to the scan cap. | Only `Enter`, the button and `Refresh` read it. `FilesScreen.test.tsx`. |
| SE-8 | `lib/s3/connection-client.ts` | A failing listing request was sent three times and counted once. | Reading ahead has its own client without retries. `connection-client.test.ts`. |

### Accepted

| ID | File | Scenario | Why it is accepted |
|---|---|---|---|
| SE-9 | `app/removal.ts`, `lib/storage/uploads.ts`, `journal-store.ts` | A transfer or move running in another tab keeps its lease through the lock (C-27), finishes, and may leave an upload or journal row for the removed connection. | The rows hold no key. Stopping it would abort transfers of every connection in that tab, or need a new tab message. Forget this device deletes them. |
| SE-10 | `features/vault/ChangePassphraseDialog.tsx` | Auto-lock or a lock from another tab during the change, before the swap: the Locked screen shows and the change is dropped without a notice. Unlock then wants the old passphrase. | The window is the one or two seconds of key derivation, and auto-lock needs minutes of idle time. Nothing is half applied. A notice on the Locked screen is a product change. |
| SE-11 | `features/files/FilesScreen.tsx` | Downloading many selected search results sends one `HEAD` each at once. | Requests go to the person's own provider, one per file they chose. |
| SE-12 | `lib/storage/vault.ts`, forms | Typed passphrases are component state (and the value of their field) until the form closes; "dropped on lock" releases references, it does not wipe memory. | A limit of the platform, documented in technical spec section 9. |
| SE-13 | `lib/storage/locks.ts` | Without Web Locks, a save or the re-encryption at unlock runs while another tab may write. | The re-encryption writes in one transaction that aborts when records changed. Current browsers have Web Locks in every context that has Web Crypto. |

## 5. Checked and found as intended

- **Change passphrase:** one test per failure point (read, old key, open, new key, seal, read-back, the swap's read, a write, the commit): the old passphrase works after each. After a committed swap only the new one works. A new salt, an IV per record; the Web Lock covers the whole change; a tab with the old key locks instead of writing. Neither passphrase reaches storage, the console, an error or the address. The fields carry `current-password` and `new-password`, and none turns autocomplete off.
- **Recent and Starred:** the cap of 50 holds on write and on read; rows are keyed by connection and bucket; removing one entry takes only that entry.
- **Prefetch and search:** nothing is listed before an unlock; an unknown or large count reads nothing; the range adds no request to another host and no logging; the notice for a result that is gone holds the file name only.
- **Headers:** no defect. `public/_headers`, the nginx and Caddy files and `vercel.json` give `/`, `/index.html` and `/theme-init.js` `no-cache`. `headers:check` without `--url` checks the file itself, so no host or zone setting can make it pass.

### Live header checks (2026-11-29)

| Address | Result |
|---|---|
| The custom domain, after the owner set the zone's Browser Cache TTL to "Respect Existing Headers" | `OK (headers match the spec on every path checked)`, exit 0 |
| The production `pages.dev` address | `OK (headers match the spec on every path checked)`, exit 0 |

`/theme-init.js` answered `Cache-Control: no-cache` on both, on the deployment of 6dffc15 and on the older deployments of d344adb, e5677e9 and 8100613. The report of `public, max-age=0, must-revalidate` on `pages.dev` was not reproduced. These deployments predate the fixes of this audit; they change no header.

## 6. Older items

| ID | Status | Cheap now? |
|---|---|---|
| SD-5 (caching of previews and downloads) | Open, needs a provider check. Unchanged in this range. | The code is small (`ResponseCacheControl: "no-store"` on the signed preview and download links), but whether each provider accepts it is not verified. Proposed, not done. |
| SD-7 (autocomplete on the edit form) | Open, needs a browser check. Unchanged in this range. | Clearing the key fields when the server changes, under field names managers do not match, is small. Proposed, not done. |
