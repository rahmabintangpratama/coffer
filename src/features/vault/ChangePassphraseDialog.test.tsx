import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LayoutContext } from "@/components/layout";
import { loadCopyGroups } from "@/lib/i18n";
import * as forget from "@/lib/storage/forget";
import { UnreadableRecordError, vault, WrongPassphraseError } from "@/lib/storage/vault";
import { SecuritySettings } from "./SecuritySettings";

// FR-101, AC-101.3, AC-101.4 and AC-101.7: the form on the Security page.
const OLD = "correct horse battery staple";
const change = vi.fn<(current: string, next: string) => Promise<void>>();
const changed = vi.fn();
const stored = (connections: number) => vi.spyOn(forget, "storedReport").mockResolvedValue({ connections, journal: 0, starred: 0, recent: 0, uploads: 0 });

beforeAll(async () => { await loadCopyGroups("sec", "stored", "forget", "reveal", "conn", "ob"); });
beforeEach(() => {
  change.mockReset().mockResolvedValue(undefined);
  changed.mockReset();
  vi.spyOn(vault, "changePassphrase").mockImplementation(change);
  vi.spyOn(vault, "isUnlocked").mockReturnValue(true);
});
afterEach(() => { vi.restoreAllMocks(); });

async function openForm() {
  render(
    <LayoutContext value="compact">
      <SecuritySettings autoLockMinutes={15} onAutoLock={vi.fn()} savedCount={2} onLock={vi.fn()} onForget={() => Promise.resolve()} onPassphraseChanged={changed} />
    </LayoutContext>,
  );
  const button = await screen.findByRole("button", { name: "Change passphrase" });
  await waitFor(() => { expect(button).toBeEnabled(); });
  await userEvent.click(button);
  return screen.findByRole("dialog", { name: "Change passphrase" });
}
const fill = async (dialog: HTMLElement, current: string, next: string, again = next) => {
  for (const [label, value] of [["Current passphrase", current], ["New passphrase", next], ["Repeat new passphrase", again]] as const) {
    const input = within(dialog).getByLabelText(label);
    await userEvent.clear(input);
    if (value !== "") await userEvent.type(input, value);
  }
};
const submit = (dialog: HTMLElement) => within(dialog).getByRole("button", { name: "Change it" });

describe("change passphrase", () => {
  beforeEach(() => { stored(2); });

  it("asks for the current one and the new one twice, with managers told which is which", async () => {
    const dialog = await openForm();
    expect(within(dialog).getByLabelText("Current passphrase")).toHaveAttribute("autocomplete", "current-password");
    for (const label of ["New passphrase", "Repeat new passphrase"]) expect(within(dialog).getByLabelText(label)).toHaveAttribute("autocomplete", "new-password");
    expect(submit(dialog)).toBeDisabled();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it("says a new passphrase is too short, or strong from 16 characters, and that the two differ", async () => {
    const dialog = await openForm();
    await fill(dialog, OLD, "elevenchars");
    expect(within(dialog).getByText("Use at least 12 characters.", { exact: false })).toBeInTheDocument();
    expect(submit(dialog)).toBeDisabled();
    await fill(dialog, OLD, "sixteen characters", "sixteen charactors");
    expect(within(dialog).getByText("The two new passphrases don’t match.")).toBeInTheDocument();
    expect(submit(dialog)).toBeDisabled();
    await fill(dialog, OLD, "sixteen characters");
    expect(submit(dialog)).toBeEnabled();
    expect(change).not.toHaveBeenCalled();
  });

  it("changes it, closes and tells the app", async () => {
    const dialog = await openForm();
    await fill(dialog, OLD, "a new passphrase here");
    await userEvent.click(submit(dialog));
    expect(change).toHaveBeenCalledWith(OLD, "a new passphrase here");
    await waitFor(() => { expect(screen.queryByRole("dialog", { name: "Change passphrase" })).toBeNull(); });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  for (const [name, error, message] of [
    ["a wrong current passphrase", new WrongPassphraseError(), "That isn’t your current passphrase."],
    ["a record it cannot open", new UnreadableRecordError(), "One saved connection can’t be opened with this passphrase. Remove it in Connections, then try again. Nothing was changed."],
    ["any other failure", new Error("quota"), "The passphrase wasn’t changed. Your current one still works. Try again."],
  ] as const) {
    it(`says so after ${name} and stays open`, async () => {
      change.mockRejectedValueOnce(error);
      const dialog = await openForm();
      await fill(dialog, OLD, "a new passphrase here");
      await userEvent.click(submit(dialog));
      expect(await within(dialog).findByText(message)).toBeInTheDocument();
      expect(changed).not.toHaveBeenCalled();
    });
  }

  it("forgets what was typed when it is closed", async () => {
    const dialog = await openForm();
    await fill(dialog, OLD, "a new passphrase here");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Change passphrase" }));
    expect(within(await screen.findByRole("dialog", { name: "Change passphrase" })).getByLabelText("Current passphrase")).toHaveValue("");
  });
});

describe("AC-101.7 nothing saved", () => {
  it("is off, with the reason", async () => {
    stored(0);
    render(<SecuritySettings autoLockMinutes={15} onAutoLock={vi.fn()} savedCount={0} onLock={vi.fn()} onForget={() => Promise.resolve()} onPassphraseChanged={changed} />);
    const button = await screen.findByRole("button", { name: "Change passphrase" });
    await screen.findByText("0 connections", { exact: false });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/No connections are saved on this device/);
  });
});
