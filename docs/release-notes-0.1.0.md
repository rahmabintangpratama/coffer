# Coffer 0.1.0 release notes

- **Purpose:** the text of the 0.1.0 release announcement, published with the git tag `v0.1.0`.
- **Status:** Accepted
- **Last updated:** 2026-11-29
- **Source files in `design/`:** none
- **Related:** [../CHANGELOG.md](../CHANGELOG.md), [release-checklist.md](release-checklist.md), [security-audit-0.1.0.md](security-audit-0.1.0.md), [security-audit-0.1.0-delta.md](security-audit-0.1.0-delta.md), [contrast-report.md](contrast-report.md), [manual-test-plan.md](manual-test-plan.md)

## Coffer 0.1.0

This is an alpha release. Use a throwaway bucket and a key limited to it.

Coffer is a file manager for the S3-compatible bucket you already have. It runs in your browser as a static site: there is no server, no account and no database. Your browser signs each request with the keys you type in and sends it straight to your provider. The keys never go anywhere else.

### What you can do

- Connect with a preset for Cloudflare R2, Backblaze B2, Wasabi, Amazon S3, DigitalOcean Spaces, MinIO and 14 more services, or any other S3-compatible endpoint. A step-by-step test tells you what is wrong (wrong key, wrong region, missing CORS rule) and gives you the rule to paste for the address you are on.
- Browse folders as a list or a grid, search the folder or the whole bucket by name, sort, and select many files. Upload files and folders, including large files in parts. Download.
- Preview images, video, audio, PDF, text and code, SVG, Markdown and HTML. HTML is shown as source or in a sandbox that cannot run scripts.
- Rename, copy, move and delete. Deleted files go to a Trash you can restore from, and the last action can be undone.
- Make a share link for a chosen time.
- Star files, see recent ones, and calculate how much the bucket holds.
- Keep a connection on this device, encrypted with a passphrase of your choice, edit or remove it, and lock it again. "Forget this device" removes what Coffer stored.
- Connect with a read-only key and Coffer turns off every action that would write.

### What was checked

- **Security:** two reviews of the source. The first found problems that are fixed (for example, a saved connection could be pointed at another host by someone with access to your browser profile). The [review of later changes](security-audit-0.1.0-delta.md) found four low-severity problems, also fixed. Neither executed the code for the review, and some questions depend on your provider or browser and are still open.
- **Content-Security-Policy:** the end-to-end tests fail on an unexpected console error or any policy violation, under the real headers. No inline script, no third-party origin, self-hosted fonts.
- **Accessibility:** automated checks only. axe finds no serious or critical issue on the checked screens in light and dark at 375, 768 and 1440 px, and the keyboard paths run in CI. A contrast pass measured 254 colour pairs in Chromium, WebKit and Firefox ([report](contrast-report.md)); the known deviations are documented.
- **Performance:** a Lighthouse run on a mobile profile stays within its budgets, and the JavaScript of the first screen (Welcome and Unlock) stays under 120 KiB gzip.
- **Browsers:** Chromium, WebKit and Firefox in automated tests. By hand, only repeated reloads in Safari on macOS.

### Known gaps

- Providers are verified only on Cloudflare R2 and the RustFS test server. The other presets are untested.
- No manual screen-reader pass (VoiceOver or NVDA).
- Not tried on a real iPhone.
- Local Network Access and temporary credentials were not checked by hand.

### Known limits

- Providers that do not allow browser access (for example Oracle OCI) cannot be used. Coffer says so during the connection test.
- Coffer needs a CORS rule on the bucket. The connection test shows the exact rule.
- Command palette, folder download as zip, resume of interrupted uploads, drag to move, coach tips, changing the passphrase and a demo workspace come in a later version.

### Install

There is nothing to install. Open the address and connect a bucket.
