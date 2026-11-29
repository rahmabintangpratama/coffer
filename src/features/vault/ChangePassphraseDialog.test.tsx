import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LayoutContext } from "@/components/layout";
import { loadCopyGroups } from "@/lib/i18n";
import * as forget from "@/lib/storage/forget";
import { UnreadableRecordError, vault, WrongPassphraseError } from "@/lib/storage/vault";
import type { ConnectionSummary } from "@/lib/types";
import type { RemovalPlan } from "./ConnectionsSettings";
import { SecuritySettings } from "./SecuritySettings";

// FR-101, AC-101.3, AC-101.4 and AC-101.7: the form on the Security page.
const OLD = "correct horse battery staple";
const change = vi.fn<(current: string, next: string) => Promise<void>>();
const changed = vi.fn();
const removal = vi.fn<(connection: ConnectionSummary) => Promise<"removed" | "blocked" | "leaving">>();
const inspect = vi.fn<(connection: ConnectionSummary) => Promise<RemovalPlan>>();
const plan: RemovalPlan = { unfinished: [], transfers: 0, uploads: 0, starred: 2, recent: 3 };
const odd: ConnectionSummary = { id: "odd", name: "old-photos", providerId: "custom", fields: {}, endpoint: "https://s3.example.test", region: "us-east-1", addressingStyle: "path", bucket: "old-photos", access: "readWrite", createdAt: "2026-01-01T00:00:00Z" };
const stored = (connections: number) => vi.spyOn(forget, "storedReport").mockResolvedValue({ connections, journal: 0, starred: 0, recent: 0, uploads: 0 });

beforeAll(async () => { await loadCopyGroups("sec", "stored", "forget", "reveal", "conn", "ob"); });
beforeEach(() => {
  change.mockReset().mockResolvedValue(undefined);
  changed.mockReset();
  removal.mockReset().mockResolvedValue("removed");
  inspect.mockReset().mockResolvedValue(plan);
  vi.spyOn(vault, "changePassphrase").mockImplementation(change);
  vi.spyOn(vault, "isUnlocked").mockReturnValue(true);
  // jsdom has no Web Locks; the browsers Coffer supports do.
  Object.defineProperty(navigator, "locks", { value: {}, configurable: true });
});
afterEach(() => { vi.restoreAllMocks(); Reflect.deleteProperty(navigator, "locks"); });

async function openForm() {
  render(
    <LayoutContext value="compact">
      <SecuritySettings autoLockMinutes={15} onAutoLock={vi.fn()} savedCount={2} onLock={vi.fn()} onForget={() => Promise.resolve()} onPassphraseChanged={changed} removal={{ inspect, remove: removal }} />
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

describe("AC-101.5 a browser without Web Locks", () => {
  it("keeps the button off and says why", async () => {
    stored(2);
    Reflect.deleteProperty(navigator, "locks");
    render(
      <LayoutContext value="compact">
        <SecuritySettings autoLockMinutes={15} onAutoLock={vi.fn()} savedCount={2} onLock={vi.fn()} onForget={() => Promise.resolve()} onPassphraseChanged={changed} removal={{ inspect, remove: removal }} />
      </LayoutContext>,
    );
    const button = screen.getByRole("button", { name: "Change passphrase" });
    await screen.findByText("This browser can’t make other tabs wait during a change, so you can’t change the passphrase here.");
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/can’t change the passphrase here/);
  });
});

describe("change passphrase", () => {
  beforeEach(() => { stored(2); });

  it("asks for the current one and the new one twice, with managers told which is which", async () => {
    const dialog = await openForm();
    expect(within(dialog).getByLabelText("Current passphrase")).toHaveAttribute("autocomplete", "current-password");
    for (const label of ["New passphrase", "Repeat new passphrase"]) expect(within(dialog).getByLabelText(label)).toHaveAttribute("autocomplete", "new-password");
    expect(submit(dialog)).toBeDisabled();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it("AC-9.9 each of the three fields shows and hides on its own, and all start hidden when it opens again", async () => {
    const dialog = await openForm();
    const buttons = within(dialog).getAllByRole("button", { name: "Show passphrase" });
    expect(buttons).toHaveLength(3);
    const [, second] = buttons;
    if (!second) throw new Error("no second button");
    await userEvent.click(second);
    expect(within(dialog).getByLabelText("New passphrase")).toHaveAttribute("type", "text");
    expect(within(dialog).getByLabelText("Current passphrase")).toHaveAttribute("type", "password");
    expect(within(dialog).getByLabelText("Repeat new passphrase")).toHaveAttribute("type", "password");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Change passphrase" }));
    const again = await screen.findByRole("dialog", { name: "Change passphrase" });
    expect(within(again).getByLabelText("New passphrase")).toHaveAttribute("type", "password");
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

describe("AC-101.8 a saved connection the passphrase cannot open", () => {
  beforeEach(() => { stored(2); });

  async function refused() {
    change.mockRejectedValueOnce(new UnreadableRecordError([odd]));
    const dialog = await openForm();
    await fill(dialog, OLD, "a new passphrase here");
    await userEvent.click(submit(dialog));
    await within(dialog).findByRole("button", { name: "Remove this connection" });
    return dialog;
  }

  it("names it, says nothing changed and offers Remove this connection and Cancel", async () => {
    const dialog = await refused();
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/old-photos.* can’t be opened with your current passphrase, so nothing was changed/);
    expect(within(dialog).getByText(/Your bucket and its files aren’t touched/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Change it" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(removal).not.toHaveBeenCalled();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it("Cancel removes nothing and closes", async () => {
    const dialog = await refused();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => { expect(screen.queryByRole("dialog", { name: "Change passphrase" })).toBeNull(); });
    expect(removal).not.toHaveBeenCalled();
  });

  const button = (dialog: HTMLElement, name: string) => within(dialog).getByRole("button", { name });
  async function asked() {
    const dialog = await refused();
    await userEvent.click(button(dialog, "Remove this connection"));
    await within(dialog).findByRole("button", { name: "Remove" });
    return dialog;
  }

  it("AC-102.5 asks first, listing what goes, with Cancel focused", async () => {
    const dialog = await asked();
    expect(inspect).toHaveBeenCalledWith(odd);
    expect(removal).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/Remove old-photos/)).toBeInTheDocument();
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(3);
    expect(button(dialog, "Cancel")).toHaveFocus();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it("removes nothing on a repeated Enter, a double click or Cancel", async () => {
    const dialog = await asked();
    // The second click of a double click that started on the button before.
    fireEvent.click(button(dialog, "Remove"), { detail: 2 });
    expect(removal).not.toHaveBeenCalled();
    // Enter goes to the focused Cancel, back to the refusal, where Cancel has the focus again.
    await userEvent.keyboard("{Enter}");
    expect(button(dialog, "Remove this connection")).toBeInTheDocument();
    expect(button(dialog, "Cancel")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => { expect(screen.queryByRole("dialog", { name: "Change passphrase" })).toBeNull(); });
    expect(removal).not.toHaveBeenCalled();
  });

  it("Remove, confirmed, removes that one and brings the filled form back", async () => {
    const dialog = await asked();
    await userEvent.click(button(dialog, "Remove"));
    expect(removal).toHaveBeenCalledWith(odd);
    expect(await within(dialog).findByRole("status")).toHaveTextContent(/old-photos.* was removed/);
    expect(within(dialog).getByLabelText("Current passphrase")).toHaveValue(OLD);
    await userEvent.click(submit(dialog));
    await waitFor(() => { expect(changed).toHaveBeenCalled(); });
  });

  it("AC-101.11 keeps the busy confirmation when the app is leaving this screen", async () => {
    removal.mockResolvedValueOnce("leaving");
    const dialog = await asked();
    await userEvent.click(button(dialog, "Remove"));
    expect(removal).toHaveBeenCalledWith(odd);
    expect(button(dialog, "Remove")).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).queryByRole("button", { name: "Change it" })).toBeNull();
  });

  it("says when unfinished moves block the removal, before asking and after, and when it fails", async () => {
    inspect.mockResolvedValueOnce({ ...plan, unfinished: [{} as RemovalPlan["unfinished"][number]] });
    removal.mockResolvedValueOnce("blocked").mockRejectedValueOnce(new Error("quota"));
    const dialog = await refused();
    await userEvent.click(button(dialog, "Remove this connection"));
    expect(await within(dialog).findByText(/has a move that isn’t finished/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Remove" })).toBeNull();
    for (const message of [/has a move that isn’t finished/, /couldn’t be removed/]) {
      await userEvent.click(button(dialog, "Remove this connection"));
      await userEvent.click(await within(dialog).findByRole("button", { name: "Remove" }));
      expect(await within(dialog).findByText(message)).toBeInTheDocument();
    }
  });
});

describe("AC-101.6 on screen", () => {
  it("leaves no passphrase in the page, the address or the console after a change or a failure", async () => {
    const console_ = (["log", "info", "warn", "error", "debug"] as const).map((method) => vi.spyOn(console, method));
    change.mockRejectedValueOnce(new Error("quota"));
    stored(2);
    const dialog = await openForm();
    await fill(dialog, OLD, "a new passphrase here");
    await userEvent.click(submit(dialog));
    await within(dialog).findByRole("alert");
    // They stay in the password fields (React mirrors a field's value into its attribute) and are in no text or label.
    const outside = () => document.body.textContent + [...document.querySelectorAll("*")].flatMap((node) => [...node.attributes].filter((attribute) => attribute.name !== "value").map((attribute) => attribute.value)).join(" ");
    for (const passphrase of [OLD, "a new passphrase here"]) expect(outside()).not.toContain(passphrase);
    await userEvent.click(submit(dialog));
    await waitFor(() => { expect(changed).toHaveBeenCalledWith(); });
    expect(window.location.href).not.toMatch(/passphrase|horse/);
    for (const spy of console_) for (const call of spy.mock.calls) expect(String(call)).not.toMatch(/horse|new passphrase here/);
  });
});

describe("AC-101.7 nothing saved", () => {
  it("is off, with the reason", async () => {
    stored(0);
    render(<SecuritySettings autoLockMinutes={15} onAutoLock={vi.fn()} savedCount={0} onLock={vi.fn()} onForget={() => Promise.resolve()} onPassphraseChanged={changed} removal={{ inspect, remove: removal }} />);
    const button = await screen.findByRole("button", { name: "Change passphrase" });
    await screen.findByText("0 connections", { exact: false });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/No connections are saved on this device/);
  });
});
