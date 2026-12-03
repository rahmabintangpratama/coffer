# Changelog

All notable changes to Coffer are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/). Versions below `1.0.0` may change without notice between releases.

## [Unreleased]

## [0.2.0] - 2026-11-30

Continue an upload that a reload cut off, and a fix for lost data in moves.

### Security and data loss fix

- **Earlier versions could delete a file without copying it.** Moving, renaming or restoring a file onto another file of exactly the same size, where either was large (stored in parts) or the provider gave no `ETag`, kept the old file at the destination, deleted the source and reported success. This affects 0.1.0 to 0.1.4. If your bucket keeps versions, the lost file may be there. [What was affected](docs/security-audit-0.2.0-delta.md#10-au-1-in-plain-words-could-a-move-lose-data-before-this-release).
- A source is now deleted only after the destination is shown to hold the copy just made, and the source has not changed. Where that cannot be shown, the operation stops and the source stays.
- Two items that would get the same name are both kept. A restore of a whole batch and an Undo no longer replace a file you were not asked about. Undo is no longer offered after a Merge. A folder moved into a folder that holds it no longer writes over its own files.
- Resume and Discard of an interrupted move act only on the bucket it belongs to and never on one another tab is running; a removed connection's waiting work no longer starts.
- Keys listed by a provider that does not confirm their encoding are no longer decoded, so another file cannot be hit.
- Pasting another endpoint while editing a connection empties the keys typed before.

### Added

- An upload cut off by a reload is paused, and the transfer panel offers to continue it: choose the same file again (same name, size and modified time) and only the missing parts are sent, or discard it.
- A paused upload is kept for 7 days, counted from when it started. After that Coffer discards it the next time you unlock or connect that bucket, and says so.

### Changed

- A reload no longer cancels unfinished uploads. Uploads cut off by a version without this feature are cancelled once, with a notice.
- AWS keys limited by a policy need `s3:ListMultipartUploadParts` to continue an upload.
- The [deploy guide](docs/deploy/README.md#abort-unfinished-uploads) suggests a bucket lifecycle rule that aborts unfinished uploads after 7 days. It removes parts that Coffer cannot, for example after you clear the browser's data. Coffer does not set the rule, and a shorter one removes uploads Coffer still offers to continue.

### Fixed

Found by the [review of this feature](docs/security-audit-0.2.0-delta.md) before the release:

- Before continuing, Coffer compares three 64 KiB pieces of the file (start, middle, end). A file with the same name, size and modified time and other content there is refused, with `Start over` and `Discard`. An upload paused by an earlier build has nothing to compare with and can only be discarded.
- When Remove connection or Forget this device drops an upload it could not cancel, Coffer says that parts may remain at the provider and names the lifecycle rule.
- The screen of a locked, out of sync tab now looks like the other full screens.
- Continuing keeps a part only if the provider lists it with the `ETag` this browser recorded; any other part is sent again. A list of parts that loops is no longer read for ever.
- A saved connection's paused uploads are no longer shown to, or ended by, another connection to the same bucket. A continued upload belongs to the connection that continues it.
- A file chosen before the upload was discarded in another tab is not uploaded. A tab no longer aborts an upload another tab is taking over.
- An upload the provider seems to have lost, or one tried again after its cancellation failed, is aborted before a new one starts, so no parts are left behind.
- Forget this device aborts paused uploads of the connections that are open.
- A key that may not continue an upload is told which permission it needs.
- A tab that cannot load the part that hears the other tabs now locks itself and asks for a reload, instead of staying unlocked.

### Included since 0.1.4

- A missing file is a 404 that is not cached, which ends the blank page a deployment could cause.
- If the app does not start, the page says so, offers `Reload` and says how to clear cached files without losing saved connections.

### Known gaps

- Continuing an upload was checked by hand on Cloudflare R2 only, in Chrome on macOS. Other providers are not tested, apart from the RustFS test server.
- Not tested in Safari: whether a download started during an upload makes the upload fail.
- The lifecycle rule was not checked on any provider.
- A file with the same name, size and modified time that differs only between the three compared pieces is still taken for the same one ([SE-1](docs/security-audit-0.2.0-delta.md)).
- The new check of moves and restores has not been tried on a real provider, only on the RustFS test server.
- The automated security reviews covered the app partly and ran no code.
- Continuing was checked on Cloudflare R2 before the changes to which parts are kept and which file is accepted, not after them.
- The gaps listed under 0.1.0 still apply.

## [0.1.4] - 2026-11-29

No more blank page after a deployment.

### Fixed

- A reload during or after a deployment could leave a blank white page: the host answered a missing script with the app's page, and the browser kept it for a year. A missing file is now a 404 that is not cached.

### Added

- If the app does not start, the page says so, offers `Reload` and says how to clear cached files without losing saved connections.

### Changed

- Every file under `assets/` has a new name, so a browser that kept a wrong answer asks again. The first visit after the update downloads the app anew.
- An address that is not a file shows a "not found" page instead of the app.

### Known gaps

The gaps listed under 0.1.0 still apply. This build also contains the work on continuing an upload after a reload, listed under Unreleased. It has not been checked against any storage provider and is not released until 0.2.0.

## [0.1.3] - 2026-11-29

A smaller first screen, and a clearer word on what protects your saved keys.

### Added

- Security says what the encryption of saved connections protects, and what it does not.

### Changed

- The first screen downloads less: about 7 KiB less JavaScript on Welcome and Unlock.

### Removed

- The link to the source repository on About.

### Known gaps

The gaps listed under 0.1.0 still apply.

## [0.1.2] - 2026-11-29

Showing what you type, and tighter handling of what the browser keeps.

### Added

- A button in each passphrase field, and in the secret key and session token fields, to show what you typed. It hides the text again on a lock, when the form closes, when you change page and when the tab goes to the background.
- When a lock stops a change of passphrase, the Unlock screen says that the passphrase was not changed.

### Changed

- While you edit a saved connection, password managers are not offered the key fields, and the fields are emptied when the endpoint moves to another server.
- More room between the line under the search box and the filter chips.

### Fixed

- Removing the open connection from a refused change of passphrase goes straight to the next screen.

### Security

- Preview and download links ask your provider to answer with `no-store`, so the browser keeps no copy of the file under the link. Share links are unchanged.
- Records of uploads and moves that a removed connection left in this browser are deleted at the next unlock. Records written by earlier versions stay.

### Known gaps

The gaps listed under 0.1.0 still apply. The `no-store` request on preview and download links is verified on the RustFS test server only.

## [0.1.1] - 2026-11-29

A round of polish after an audit of the live site, and change of passphrase.

### Added

- **Change passphrase** in Settings, Security. Every saved connection is encrypted again; other tabs lock.
- A page for recent files, with Clear recent (with Undo) and a remove button per file.
- Search results say how old they are, with Refresh.
- New is available on Home from tablet widths.
- When a saved connection blocks a change of passphrase, it is named and can be removed there.

### Changed

- The logo and the collapse button sit at the top of the sidebar and the rail on every page, with a compact New button under them on Home and Files. One highlight marks the current page, also More on a phone.
- A new connection is named after its bucket.
- The search box reads "Search in {folder}", and a line under it says what Enter does while it has focus.
- Typing never reads the bucket. When Coffer already knows a bucket holds under 5,000 files, it reads the list ahead as you focus the search box, so the first search is instant.
- Home shows five recent files.
- After closing the viewer, the file you saw last is selected.
- Less text on Security, Home, Starred, Storage, About and Connections.

### Fixed

- Pages show that they are loading instead of staying blank.
- A search result that no longer exists leaves the list with a notice.

### Security

- The limit of 50 recent files also holds when the list is read.
- Removing the connection that blocks a passphrase change now asks first and lists what goes.
- The passphrase change is refused in a browser that cannot make other tabs wait, never lowers the work factor, and no longer takes a passing error for a wrong passphrase.
- Undo of Clear recent puts nothing back after a later clear or after the connection was removed. Removing a connection locks the other tabs.
- Typing never reads the bucket, also when the cached list is old. Reading ahead no longer retries past its five requests.
- Findings: [security audit of 0.1.1](docs/security-audit-0.1.1-delta.md).

### Known gaps

The gaps listed under 0.1.0 still apply.

## [0.1.0] - 2026-11-29

First public release. Coffer is a browser-only, mobile-first file manager for S3-compatible object storage. It is a static site: there is no backend, database or account, and the browser signs every request with the keys you enter and talks directly to your provider.

Changed and Fixed are relative to the builds that could be tried before this release.

### Added

- **Connect.** Guided connection for 21 provider presets (one of them for any other S3-compatible endpoint), with a step-by-step connection test and a ready-to-paste CORS rule for the address you are using. A key that can only read connects read-only.
- **Browse.** Folder navigation with breadcrumbs, a list and a grid with image thumbnails, sorting, type and date filters, and "Load all" with a cap.
- **Search.** Typing filters the current folder. Enter searches the whole bucket by file and folder name; a small bucket is searched as you type. Results have the same menus and selection as the file list.
- **Upload and download.** Files and folders, large files in parts, a transfer panel with cancel and retry, and download.
- **Preview.** Images, video, audio, PDF, text and code, SVG, Markdown and HTML, with Details, rename, move and trash from the viewer.
- **File operations.** Rename, copy, move and delete, with a Trash you can restore from and Undo. An interrupted move can be resumed or discarded.
- **Share links.** Presigned links with a chosen expiry, shown once in the dialog and never stored.
- **Starred, Recent and Storage.** Starred items and recent files kept in this browser, and storage usage calculated on request.
- **Connections.** Save a connection on this device behind a passphrase, with auto-lock and cross-tab lock. Add, test, edit and remove connections, and "Forget this device".
- **Keyboard shortcuts** on the file list, `/` and Ctrl/⌘+K for search, and `?` for the shortcut sheet.
- **Any static host.** Configurations for Cloudflare Pages, Netlify, Vercel, nginx and Caddy from one header file, hosting under a path, and GitHub Pages as a documented weaker option.
- **Accessibility.** A keyboard path for every flow, visible focus, 44 px touch targets on mobile, light and dark themes and reduced motion.

### Changed

- On phones the menu button and drawer are gone: the bottom bar, the More sheet and the connection switcher cover them.
- The search box on phones has a shorter hint, and the read-only label moved to the filter row on Files.
- "Forget this device" removes only what Coffer stored, so other apps on a shared address keep their data. A shared address is announced on the first screen.

### Fixed

- Viewer: buttons visible in the dark theme, its More menu opens, Details opens beside the right file, Back returns to the folder, and notices show inside it.
- Double-click opens a file, and focus returns to the list after dialogs, panels and notices.
- Trash shows a trashed folder as one entry and picks up changes made elsewhere.
- Notices leave on time, Undo closes them and names what was restored, and they no longer cover the sidebar.
- Recovering an interrupted move does not overwrite newer files, and only interrupted operations count as interrupted.
- Search finds folders that exist only as part of file names, and results no longer flicker while typing.
- A read-only key is offered read-only access also when the bucket's listed file is empty or already gone.

### Security

- A strict Content-Security-Policy with no inline script, no `unsafe-eval` and no third-party script. Fonts are self-hosted. Hosts that can send headers also send `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin` and related headers.
- Keys, session tokens and passphrases are never logged, put in a URL or stored unencrypted. Coffer never logs or stores presigned links.
- Saved keys open only for the server, region, bucket and folder they were saved for, and an edited connection never sends saved keys to another server.
- Restoring a folder from the Trash asks before it overwrites files.
- A lock that arrives during an unlock, or while an edited connection is being saved, wins. Thumbnails and storage usage keep nothing after a lock.
- The browser is told not to cache the signed links and pictures behind thumbnails.
- Invisible and text-direction characters in object names cannot disguise a name.
- No analytics, telemetry or error-reporting SDK.

### Known limits

- Providers that do not allow browser access (for example Oracle OCI) cannot be used. Coffer says so during the connection test.
- Not in this release: command palette, folder download as .zip, resume of interrupted uploads, drag to move, coach tips, changing the passphrase and a demo workspace.

### Known gaps

- Providers are verified only on Cloudflare R2 and the RustFS test server. The other presets are untested.
- No manual screen-reader pass (VoiceOver or NVDA).
- Not tried on a real iPhone.
- Local Network Access and temporary credentials were not checked by hand.
- Six security questions depend on provider or browser behaviour and are open: see section 4 of [the audit](docs/security-audit-0.1.0.md) and of [the later review](docs/security-audit-0.1.0-delta.md).

### Verification

See [docs/release-checklist.md](docs/release-checklist.md) for the evidence behind this release.

[Unreleased]: https://github.com/rahmabintangpratama/coffer/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/rahmabintangpratama/coffer/compare/v0.1.4...v0.2.0
[0.1.4]: https://github.com/rahmabintangpratama/coffer/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/rahmabintangpratama/coffer/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/rahmabintangpratama/coffer/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/rahmabintangpratama/coffer/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/rahmabintangpratama/coffer/releases/tag/v0.1.0
