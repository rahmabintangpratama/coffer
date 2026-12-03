# Security audit for Coffer 0.2.0: resume of an upload (M12a)

- **Purpose:** the review of resume after a reload (FR-42), before the tag `v0.2.0`.
- **Status:** Findings fixed or accepted. The `security-audit` skill ran twice: quick over the app (section 7) and standard over the three areas that run left out (section 9). Both are source reviews without a sandbox; dynamic checks came from the repository's tests.
- **Last updated:** 2026-12-03
- **Source files in `design/`:** [SECURITY-DESIGN.md](../design/SECURITY-DESIGN.md) (read only)
- **Related:** [release-checklist.md](release-checklist.md), [technical-spec.md](technical-spec.md) sections 7 and 11, [the 0.1.1 delta audit](security-audit-0.1.1-delta.md), [open-questions.md](open-questions.md)

## 1. Plan

Range: `git diff v0.1.3..0513081`. The owner asked for `v0.1.4..HEAD`, but M12a was committed before `v0.1.4` ([C-81](open-questions.md#owner-confirmed-decisions)), so that range holds no resume code. The boot watchdog and 404 changes of 0.1.4, also in the wider range, were not reviewed.

| Area | Files | Risks looked for | Tests |
|---|---|---|---|
| A. Records | `lib/storage/db.ts`, `uploads.ts`, `connection-data.ts`, `sweep.ts` | secrets stored, rows that outlive their connection | storage and unit tests |
| B. Same file and parts | `lib/s3/upload.ts` | a wrong object, an unchecked part, a list that never ends | `resume.test.ts`, integration against RustFS |
| C. Which connection | `app/paused-uploads.ts`, `removal.ts`, `lock.ts` | another identity acting, uploads of other clients, a record lost | unit tests, `upload.spec.ts` |
| D. Locks, tabs, lock and discard | `lib/storage/locks.ts`, `features/transfers/*`, `lib/storage/vault.ts` | two writers, an action that undoes another | unit tests, `upload.spec.ts` |
| E. Failures, requests, messages | `lib/s3/errors.ts`, `pool.ts`, `TransferPanel.tsx` | retry storms, secrets in text or addresses | unit and component tests |

## 2. How the review was run

- **Manual source review**, one reviewer, then the `security-audit` skill (section 7). Every fix has a test that failed before it.
- **Read in depth:** the files of the plan. `pnpm audit --prod` reports no known vulnerability, and the range changes no dependency.
- **Coverage:** one pass. It is not exhaustive. Nothing was run against a real provider.

## 3. Summary

No critical or high finding.

| ID | Title | Severity | Result |
|---|---|---|---|
| SE-1 | Name, size and modified time can match a different file | Medium | Fixed (option 3), residual risk recorded |
| SE-2 | Parts were completed without comparing their ETags with the record | Low | Fixed |
| SE-3 | Any connection to the bucket acted on a saved connection's uploads | Low | Fixed |
| SE-4 | A continued upload kept its old owner, so Remove connection missed it | Low | Fixed |
| SE-5 | A file chosen before a Discard in another tab was uploaded anyway | Low | Fixed |
| SE-6 | The loader aborted without holding the upload's lock | Low | Fixed |
| SE-7 | Any 404 dropped the record and left the old upload at the provider | Low | Fixed |
| SE-8 | A looping part list was read for ever | Low | Fixed |
| SE-9 | Forget this device left paused uploads at the provider | Low | Fixed |
| SE-10 | A missing `s3:ListMultipartUploadParts` read as "can't write" | Informational | Fixed |
| SE-11 | A connection that was never saved is known by its place only | Low | Accepted |
| SE-12 | A record is dropped although its upload could not be aborted | Low | Accepted; the person is told |
| SE-13 | Stop transfers and lock ends a continued upload | Informational | Accepted |
| SE-14 | Continuing replaces whatever is at the key by then | Informational | Accepted |
| SE-15 | Upload records are not encrypted | Informational | Accepted |
| SE-16 | Without Web Locks the protections between tabs are absent | Informational | Accepted |
| SE-17 | The 7 days are counted by the device's clock | Informational | Accepted |
| SE-18 | A storage failure behind Choose file or Discard says nothing | Informational | Accepted |

## 4. Findings

### SE-1, a different file that looks the same

`lib/s3/upload.ts` (`sameFile`). A file counts as the same when its name, size and modified time (milliseconds) match. If the content differs, the parts already at the provider come from the old file and the rest from the new one. The upload ends as Done and the object is corrupt, with no error anywhere.

How likely: low, and not measured. It needs equal size and equal modified time with other content. Ways to get there: tools that keep the modified time (`cp -p`, `rsync -t`, unpacking an archive, sync tools), files of fixed size (disk images, containers, database files), or a program that restores the time after editing. Comparing sizes part by part is done already (`resumeUpload`) and does not help: every part but the last has the same size in both files.

| Option | What it catches | Cost |
|---|---|---|
| 1. Keep as is and say so in the app and the notes | Nothing more | Copy only; the risk stays |
| 2. Store a SHA-256 of each part when it is sent; on resume hash the same slices of the chosen file and send again, or refuse, where they differ | Any change inside a part that is already at the provider, which is every way to corrupt the object | Web Crypto, no dependency, no request. Hashing during upload and a read of the sent parts at resume (time not measured). Up to 10,000 hashes of 64 characters in a record that is rewritten after each part. Records without hashes need a rule |
| 3. Hash a small sample (for example the first and last 64 KiB of each sent part) | Changes that touch a sample | As 2 with far less reading. Misses changes elsewhere |
| 4. Compare the MD5 of each local slice with the part's `ETag` | Any change in a sent part, where the `ETag` is the MD5 | No new storage. Web Crypto has no MD5, so own code or a dependency. The `ETag` is not the MD5 with some encryption settings, and no provider was checked |
| 5. Do not continue; upload again from the start | Everything | Removes FR-42 |

**Decision and fix (owner, 2026-11-30, [C-84](open-questions.md#owner-confirmed-decisions)): option 3.** A record keeps the SHA-256 of the first, middle and last 64 KiB. Other content is refused with `Start over` and `Discard` (AC-42.14); a record without the hash can only be discarded (AC-42.15). `resume.test.ts`, integration `upload.test.ts`, `upload.spec.ts`. **Residual risk:** a file that differs only between the three pieces is still taken for the same one. Files of up to 192 KiB are covered whole, but uploads that can be continued are at least 16 MiB.

### Fixed

| ID | File | Scenario | Fix and test |
|---|---|---|---|
| SE-2 | `lib/s3/upload.ts` | A part written under the upload id by someone else, or written over, had the right size and went into the object under the provider's `ETag`. | A part counts only when the record holds the same `ETag`; others are sent again. `resume.test.ts`, integration `upload.test.ts`. |
| SE-3 | `app/paused-uploads.ts` | A second connection to the same bucket, with other keys, saw the file names of a saved connection's uploads, could continue or discard them, and aborted its old ones. | `belongsTo`: a saved connection's uploads are its own; others also need the start folder; a removed connection's are aborted. `paused-uploads.test.ts`. |
| SE-4 | `lib/s3/upload.ts` | Continue under a new connection, then remove it: the upload stayed. | The record takes the continuing connection's id. `resume.test.ts`. |
| SE-5 | `features/transfers/queue.ts` | Choose the file while it waits or has failed, Discard in another tab: the whole file was uploaded afterwards. | A missing record removes the row. `paused.test.ts`. |
| SE-6 | `app/paused-uploads.ts` | Between reading the held locks and aborting, another tab began to continue the upload and lost it. | The abort holds the lock and reads the record again. `paused-uploads.test.ts`. |
| SE-7 | `lib/s3/upload.ts` | A 404 from a proxy or a wrong address on `ListParts` started a second upload; the first one stayed, with no record. | The old upload is aborted first; a refused abort keeps the record. `resume.test.ts`. |
| SE-8 | `lib/s3/upload.ts` | A truncated list whose marker went back and forth caused requests without end. | The marker must rise and stay below the part count. `resume.test.ts`. |
| SE-9 | `app/lock.ts`, `paused-uploads.ts` | Forget deleted the records; the uploads stayed, against AC-42.6. | Aborted first, for open connections, for at most five seconds. `lock.test.ts`. |
| SE-10 | `features/transfers/TransferPanel.tsx` | The message did not point to the missing permission. | Own text for a refused continued upload. `TransferPanel.test.tsx`. |

### Accepted

| ID | File | Scenario | Why it is accepted |
|---|---|---|---|
| SE-11 | `app/paused-uploads.ts` | Someone connects the same bucket with other keys in a browser that holds uploads of a connection never saved: they see those names and may continue or discard them, as far as the provider lets their key. | A reload drops everything that identifies such a connection (AC-42.11). They need the browser profile and a key to the bucket under the same folder. Accepted by the owner (2026-11-30, C-84): fixing it means storing a derivative of the access key. |
| SE-12 | `app/removal.ts`, `lib/storage/forget.ts`, `sweep.ts` | Remove connection or Forget while the provider refuses or cannot be reached, or Forget while locked: the record goes and the parts stay and may be billed. | The person asked for the keys and data to go, and nothing could abort afterwards without keys (C-55). Accepted by the owner (C-84) with one addition: where a record is dropped without a successful abort, one line says that uploads may remain and names the lifecycle rule (AC-11.8; `removal.test.ts`, `lock.test.ts`, `upload.spec.ts`). A lifecycle rule removes the parts ([deploy guide](deploy/README.md#abort-unfinished-uploads)). A failed abort in the loader or on Discard keeps the record. |
| SE-13 | `features/transfers/queue.ts` | Stop transfers and lock aborts a continued upload, with the progress it had before. | That is what the button says and does for every running transfer (C-38, AC-41.3). |
| SE-14 | `lib/s3/upload.ts` | An object put under the key while the upload was paused is replaced when it completes, without asking. | The same as for any long upload: the choice was made when it was queued. |
| SE-15 | `lib/storage/db.ts` | Anyone with the browser profile can read endpoint, bucket, object key, upload id, ETags, file name, size and times, also while locked. | No access key, secret, token, passphrase or signed address is in a record (`resume.test.ts` pins the fields). An upload id gives nothing without keys. Encryption would hide names only, would stop the loader from sorting records while locked, and is not available to a connection never saved. The move journal is stored the same way. |
| SE-16 | `lib/storage/locks.ts` | Without Web Locks two tabs can run one upload. | Current browsers have Web Locks wherever Coffer runs (as SE-13 of 0.1.1). |
| SE-17 | `app/paused-uploads.ts` | A clock set forward aborts a paused upload early; one set back keeps it longer. | Only Coffer's own upload is affected, and the file is still with the person. |
| SE-18 | `features/transfers/paused.ts` | If IndexedDB or a chunk fails behind the button, nothing happens and the error is uncaught. | Nothing is sent or deleted. The lazy chunk case is in the 0.2.1 backlog (`vite:preloadError`). |

## 5. Checked and found as intended

- **Records:** written only by `uploadObject`, `resumeUpload`, `addPart` and the abort paths. Fields: `id`, `connectionId`, `endpoint`, `bucket`, `key`, `uploadId`, `partSize`, `size`, `parts` (number, `ETag`), `startedAt`, `file` (name, modified time), `discard`, `saved`. Not encrypted (SE-15).
- **Other clients' uploads:** the app never lists unfinished uploads; it aborts by the ids it recorded. `upload.spec.ts` puts two foreign uploads beside an expired one, one under the same key, and only the recorded one is aborted.
- **Failed aborts:** the loader keeps the record and tries again in at most 4 rounds, then at the next load; Discard keeps the row and says so; cancel marks the record `discard`.
- **Parts:** completion uses only parts that passed the check above or were sent in this run. Missing parts are sent. A truncated list means more parts are sent, never fewer.
- **Two tabs:** continue and discard take the lock without waiting and report "running in another tab".
- **Lock and passphrase change:** a running upload keeps its lease (C-27); a queued one waits for the unlock; paused rows are cleared on lock and read again. A passphrase change does not touch records.
- **Requests:** no automatic retry of a failed continue. `ListParts` takes at most one request per part. Each request is tried up to 3 times by the SDK, and a throttled part up to 3 times on top of that.
- **Messages:** errors are codes turned into copy; `AppError` keeps no SDK message, address or header. No `console` call in `src/`. Requests are signed in headers; the addresses carry the upload id and part number, to the person's own provider.

## 6. Also fixed with this review

| Item | File | Scenario | Fix |
|---|---|---|---|
| Tab sync did not fail closed | `app/App.tsx` | The tab-sync chunk failed to load: uncaught, and the tab stayed able to unlock without ever hearing Lock or Forget. Found as a flaky test ([open-questions.md](open-questions.md#tracked-flaky-tests)). | Retried once, then the vault closes and a reload screen shows (AC-9.10). `tab-sync.spec.ts`, `vault.test.ts`. |

### Live header check (2026-11-30)

`pnpm headers:check --url https://coffer.tangbin.id`: `OK (headers match the spec on every path checked)`, exit 0. The deployment checked is the one live on that day, before the commit that holds these fixes.

## 7. The `security-audit` skill (2026-11-30)

Run at commit 5527738 in the `quick` profile of full audit mode, which is **partial coverage**: four read-only reviewers (data and connection lifecycle and provider answers; rendering and signed links; headers, caching and boot; CI and build), one coverage critic and one independent verifier per candidate. Differences from the skill: the lead wrote the architecture summary instead of four reconnaissance agents, and the reviewers read their attack-class blocks from the skill instead of receiving them pasted. No OS sandbox was available, so the audit ran no target code and **confirmed nothing**: each surviving lead is `needs_validation`. The run's ledger and records are outside the repository (`~/security-audit-skill/coffer/run-2`); both of the skill's validators pass.

| ID | Lead | Skill verdict, estimate | Checked afterwards, outside the audit | Result |
|---|---|---|---|---|
| AU-1 | A move, rename, trash or restore onto a different object of the same size deletes the source without copying it (`lib/s3/operations.ts`). Older than 0.2.0 | needs validation, **Medium** | Reproduced against RustFS with two two-part objects | **Fixed** (D-58, then D-59): see section 10. Not reviewed again by the skill as a whole |
| AU-2 | `Try again` after a failed upload whose abort also failed replaces the record, so the first upload is never aborted (`features/transfers/queue.ts`). Against AC-41.5 | needs validation, Low | Not reproduced | **Fixed** (owner, 2026-11-30): the earlier upload is aborted before a new one, AC-41.6. `resume.test.ts` |
| AU-3 | An SVG preview's `blob:` URL can be opened as a document of the app (`features/preview/SvgView.tsx`) | needs validation, informational (Medium only if a browser did not apply the policy) | A throwaway test opened the hostile fixture that way in Chromium and WebKit: no script ran, the policy applied, remote images were requested | **Accepted:** informational. The request tells a third party that the file was opened, after a deliberate step by the owner of the browser. Firefox, iOS Safari and a host without headers were not checked |
| AU-4 | Netlify and Vercel may keep a missing asset's 404 for a year | **rejected** as a security finding | none | Stays as OQ-47 |

**Not covered** (the critic's additions, deferred by the profile): whether interrupted operations are kept apart between connections to one bucket; delete and restore targets derived from object names; passphrase handling, sealing and reveal (reviewed in the earlier audits).

**Hardening notes, not done:** pasting a connection string while editing does not empty key fields typed before the endpoint moved (against AC-3.11); `vault.adopt` and leases do not look at the closed flag that `put` honours (no screen can reach them after `close`); a cancelled paused upload's background discard can write a record back during a removal; a listing truncated without a continuation token ends a move early; the Pages workflow does not require a green CI run; the live header check does not read security headers on a missing asset.

## 8. The 0.1.4 changes: boot watchdog and 404

Range `v0.1.3..v0.1.4` ([ADR-012](adr/ADR-012-no-spa-fallback.md)). Source review by the skill's delivery reviewer and the lead. No defect found.

| Question | Finding |
|---|---|
| How is the message inserted? | `createElement` and `textContent` into a `<main>` appended to `body` (`scripts/boot/theme-init.template.js`). No `innerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `Function`, string timer, style element or style attribute. The only listener calls `location.reload()` |
| Inline script? | No. `/theme-init.js` is a same-origin external script under `script-src 'self'` |
| Style under the policy | A constructed style sheet in `adoptedStyleSheets`; `style-src` stays `'self'`. If a browser refused it, only the styling would be lost |
| Strings | Four copy keys and token values, put in at build time as JSON literals (`scripts/boot/render.ts`); a missing key or a placeholder fails the build. `pnpm deploy:check` fails on a stale file |
| What can steer it? | Nothing from the address, storage or a response. It shows when a module script fails or after 8 s with an empty `#root`; it is removed for good once the app mounts. No automatic reload, so no loop |
| `404.html` | Static page with one escaped title and one link to the validated base; no script or style. For GitHub Pages it carries the meta policy |
| `assets/404.html` | The text `Not found`, with no markup. Servers that type by extension label it `text/html` |
| nginx | `404` maps to `no-store` first; long caching needs status 200, 206 or 304; the security headers are `add_header ... always` and no location adds a header of its own |
| Caddy | Long caching needs an existing file; `handle_errors` sets `no-store`. The security headers on an error answer rely on Caddy keeping them; CI asserts the policy and `no-store` on the pinned image, not the other headers |
| Cloudflare Pages | Checked on 2026-12-03, with 8aa1fd5 deployed: `curl -sI https://coffer.tangbin.id/assets/does-not-exist.js` answered `404` with `cache-control: no-store`, the `content-security-policy` of `deploy/headers.json`, `cross-origin-opener-policy: same-origin`, `permissions-policy`, `referrer-policy: no-referrer`, `strict-transport-security: max-age=63072000; includeSubDomains` and `x-content-type-options: nosniff`. Its type was `text/html; charset=utf-8`, and Cloudflare added `access-control-allow-origin: *`, `nel`, `report-to` and `speculation-rules`. `pnpm headers:check --url` answered `OK` |
| Netlify, Vercel | Not verified (OQ-47) |
| GitHub Pages | Sends no custom headers; the meta policy covers the 404 page |

Cloudflare's `report-to` and `nel` headers ask browsers to send network error reports to Cloudflare. They come from the zone, not from this repository, and the project changes no zone setting; the owner may turn them off.

## 9. The skill, standard profile, three areas (2026-11-30)

Run at commit c8b6785. Scope: (a) interrupted operations across connections, (b) delete and restore targets from object names, (c) passphrase handling and sealing since 0.1.1. Everything else was out of scope. Three reviewers, a coverage critic after them and a second one at the end (both found nothing missing), and one independent verifier for each of ten leads. Differences from the skill: the lead wrote the architecture summary, reviewers read their blocks from the skill, and each verifier also did the final record checks instead of a second verifier per record. **No sandbox:** the skill ran no code and confirmed nothing. The owner asked for tests against the local RustFS fixture as dynamic evidence; the lead wrote them afterwards, each failing before its fix. Records: `~/security-audit-skill/coffer/run-3`; both validators pass.

| ID | Lead | Verifier | Evidence by test | Result |
|---|---|---|---|---|
| AU-5 | Two items planned onto one name (two trashed copies of one file, two files of one name moved from search, two `Keep both`) replace each other and both sources go | needs validation, Medium | red: `targets.test.ts`, `restore.test.ts` | Fixed (AC-32.6) |
| AU-6 | The interrupted list outlives a connection switch; Resume could run an entry against another endpoint | needs validation, Low | red: `isolation.test.ts` | Fixed (AC-45.7) |
| AU-7 | Work queued by a connection that is then removed still runs, writes a row and stops the queue | needs validation, Low | red: `isolation.test.ts` | Fixed (AC-45.8) |
| AU-8 | Undo after a Merge carries away what the folder already held | needs validation, Low | red: `journal.test.ts`, `targets.test.ts` | Fixed: no Undo after a Merge (AC-32.7) |
| AU-9 | A batch restored as one, or an Undo, replaces objects nobody was asked about | needs validation, Low | red: `operations-safety.test.ts` (RustFS) | Fixed (AC-45.9) |
| AU-10 | Keys of a provider that ignores `EncodingType` are decoded anyway, so moves and deletes hit other keys (the old lead S-5) | needs validation, Medium if such a provider exists | red: `list.test.ts` with a fake client; no real provider was found to do this | Fixed |
| AU-11 | Pasting another endpoint in Edit connection keeps typed keys (AC-3.11) | needs validation, Low | red: `autofill.test.tsx` | Fixed |
| AU-12 | Discard writes a stale copy over an operation another tab runs | needs validation, Low | red: `isolation.test.ts` | Fixed |
| AU-13 | Moving `p/p/` to `p/` writes over objects not yet read | needs validation, Low (data loss) | red: `operations-safety.test.ts` (RustFS) | Fixed (AC-45.10) |
| AU-14 | Interrupted entries are matched by endpoint and bucket, not by connection or start folder | **rejected**: the recorded design (D-41), no authority gained | none | Unchanged. A stricter rule like AC-42.13 is the owner\'s choice |

**Passphrase and sealing:** no defect found in key derivation parameters, salts and IVs, the binding of a record to its destination, the change of passphrase, locks between tabs or the show and hide fields.

**Hardening notes of this run, not done:** an existing empty folder is not seen as a clash; an Undo toast is not withdrawn by an upload or another tab; a listing truncated without a continuation token ends an operation early (nothing unlisted is deleted); `vault.adopt` and leases do not look at the closed flag; `reveal` does not compare the lock count; a swap that fails after a lock leaves no notice.

## 10. AU-1 in plain words: could a move lose data before this release?

**Yes, silently, when all of these held.** The code is the same from 0.1.0 to 0.1.4 and in the 0.2.0 builds before 8aa1fd5.

1. **An operation that removes the source:** Move, Rename, Move to trash, Restore, or the Undo of one of them. Copy and Delete forever are not affected in this way.
2. **Something already at the destination** under the same name: you answered **Replace** or **Merge**, or you pressed Undo (or restored) after something new had appeared there, or you resumed an interrupted operation whose source had changed since. For Move to trash the destination is a new folder each time, so only the resume case applies.
3. **Exactly the same size in bytes**, with other content.
4. **Coffer could not compare the contents:** either object was stored in parts (Coffer does this from 16 MiB; many other tools from smaller sizes), or the provider or CORS rule did not give the browser an `ETag`. The CORS rule Coffer suggests exposes `ETag`. Encrypted objects fell under this only where the browser could see the encryption headers.

**What happened:** Coffer took the object at the destination for a finished copy, did not copy, deleted the source, and reported success. The destination kept its old content and the source was gone. With Restore and **Replace**, the trashed copy was deleted and the current file stayed. Without versions kept by the provider, the deleted object cannot be recovered. A Copy in the same situation lost nothing, but reported success without replacing.

**Not affected:** different sizes; files below the multipart size with ordinary `ETag`s; moves to a free name.

| Build | Behaviour |
|---|---|
| 0.1.0 to 0.1.4, 0.2.0 builds up to d14db99 | As above |
| 8aa1fd5 | An object already there no longer stands for the source unless `ETag`s are comparable and equal (D-58). A copy of a large or encrypted object was still checked by size, and a source written again during a copy was deleted |
| This release | A source is deleted only after the destination carries the `ETag` of the copy just made and the source is unchanged; without an `ETag` nothing is deleted (D-59). `operations-safety.test.ts` |

Limits: content is not downloaded and compared; the proof is the provider\'s `ETag`. Another writer can still change the source between the last check and the delete. Checked on the RustFS test server, **not on R2 yet** ([manual test plan](manual-test-plan.md) B1b).
