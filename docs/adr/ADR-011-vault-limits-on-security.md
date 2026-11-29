# ADR-011: Where the vault's limits are told

- Status: Accepted
- Date: 2026-11-29
- Related: [ADR-005](ADR-005-encrypted-local-vault.md) (amended by this ADR), FR-101, AC-101.12, FR-100, AC-100.3, [C-76](../open-questions.md#owner-confirmed-decisions)

## Context

ADR-005 lists what the encrypted vault does not protect against (malware or extensions on the device, an XSS bug while unlocked, a weak passphrase guessed offline) and ends with "The UI and About say so". That stopped being true: About was made quieter (C-69) and then lost its repository link (C-76), and it never held that sentence; no other screen said it either. ADR-005 is accepted, so it is not edited.

## Decision

The limits are told on the Security page, in `What's stored on this device`, in one sentence (`stored.limits`): encryption protects the saved keys if someone copies the browser's data without the passphrase, and it does not protect against malware or browser extensions on the device, a bug in Coffer while it is unlocked, or a passphrase that is easy to guess (AC-101.12). About does not say it. This amends the sentence "The UI and About say so" of ADR-005; the rest of ADR-005 stands.

## Consequences

- The limits sit beside the list of what is stored and the note that Coffer sends nothing except to the provider, where a person looks when they ask how safe the saved keys are.
- `SecuritySettings.test.tsx` and `tests/e2e/vault.spec.ts` check that the sentence is on the Security page.
- The save screen (O51) still does not repeat it; a link from there to Security is a possible later change.

## Alternatives considered

- **Put it back on About:** About is meant to hold only the version, the statement, the license and the fonts (C-76).
- **On the save screen:** it is the moment of the decision, but the screen is already a step of onboarding with its own copy from `design/`; kept for later.
- **Edit ADR-005:** accepted ADRs are not edited (docs/AGENTS.md).
