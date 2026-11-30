import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { describe, expect, it, vi } from "vitest";
import { getPreset, providersFile } from "@/lib/providers";
import { CredentialsScreen } from "./CredentialsScreen";
import { autofillOf } from "./form-model";
import { UnlockScreen } from "./UnlockScreen";

// What password managers read: autocomplete values, a username beside each passphrase, and real forms.
const noop = () => undefined;
const input = (label: string) => screen.getByLabelText<HTMLInputElement>(label);

describe("autofill", () => {
  it("offers the access key ID as the username and the secret as its password when connecting", () => {
    render(<CredentialsScreen preset={getPreset("custom")} onBack={noop} onSubmit={noop} />);
    expect(input("Access Key ID").autocomplete).toBe("username");
    expect(input("Access Key ID").name).toBe("accessKeyId");
    expect(input("Secret Access Key").autocomplete).toBe("current-password");
    expect(input("Secret Access Key").form).toBe(input("Access Key ID").form);
    expect(input("Secret Access Key").form).not.toBeNull();
  });

  it("offers nothing while a saved connection is edited", () => {
    render(<CredentialsScreen preset={getPreset("custom")} edit={{ connectionId: "c", name: "n", endpoint: "https://s3.example-provider.test" }} onBack={noop} onSubmit={noop} />);
    expect(input("Access Key ID").autocomplete).toBe("off");
    expect(input("Secret Access Key").autocomplete).toBe("new-password");
  });

  it("AC-3.11 gives the key fields of the edit form names no manager has seen, different in every form", () => {
    const edit = { connectionId: "c", name: "n", endpoint: "https://s3.example-provider.test" };
    const first = render(<CredentialsScreen preset={getPreset("custom")} edit={edit} onBack={noop} onSubmit={noop} />);
    const names = [input("Access Key ID").name, input("Secret Access Key").name];
    for (const name of names) expect(name).not.toMatch(/key|secret|access|token|user|pass/i);
    first.unmount();
    render(<CredentialsScreen preset={getPreset("custom")} edit={edit} onBack={noop} onSubmit={noop} />);
    expect([input("Access Key ID").name, input("Secret Access Key").name]).not.toEqual(names);
  });

  it("AC-3.11 empties the key fields, also what was typed, when the endpoint moves to another server", async () => {
    render(<CredentialsScreen preset={getPreset("custom")} initialValues={{ endpoint: "https://s3.example-provider.test" }} edit={{ connectionId: "c", name: "n", endpoint: "https://s3.example-provider.test" }} onBack={noop} onSubmit={noop} />);
    await userEvent.type(input("Access Key ID"), "typed-id");
    await userEvent.type(input("Secret Access Key"), "typed-secret");
    // A change on the same server keeps them.
    await userEvent.type(input("Endpoint URL"), "/");
    expect(input("Secret Access Key")).toHaveValue("typed-secret");
    await userEvent.clear(input("Endpoint URL"));
    await userEvent.type(input("Endpoint URL"), "https://other.example.test");
    expect(input("Access Key ID")).toHaveValue("");
    expect(input("Secret Access Key")).toHaveValue("");
    // Keys typed for the new server stay while it does not change.
    await userEvent.type(input("Secret Access Key"), "new-secret");
    expect(input("Secret Access Key")).toHaveValue("new-secret");
  });

  it("AC-3.11 AU-11 empties typed keys also when a paste moves the endpoint to another server", async () => {
    render(<CredentialsScreen preset={getPreset("custom")} initialValues={{ endpoint: "https://s3.example-provider.test" }} edit={{ connectionId: "c", name: "n", endpoint: "https://s3.example-provider.test" }} onBack={noop} onSubmit={noop} />);
    await userEvent.type(input("Access Key ID"), "typed-id");
    await userEvent.type(input("Secret Access Key"), "typed-secret");
    const summary = document.querySelector<HTMLElement>("summary, [aria-expanded='false']");
    if (summary) await userEvent.click(summary);
    await userEvent.type(screen.getByLabelText("Paste here"), "https://other.example.test");
    await userEvent.click(screen.getByRole("button", { name: "Fill the form" }));
    expect(input("Endpoint URL")).toHaveValue("https://other.example.test");
    expect(input("Access Key ID")).toHaveValue("");
    expect(input("Secret Access Key")).toHaveValue("");
  });

  it("gives every preset's keys a value that fits their role", () => {
    for (const preset of providersFile.providers) {
      for (const field of preset.fields) {
        const role = field.role ?? field.id;
        if (role === "accessKeyId") expect([preset.id, autofillOf(field, false)]).toEqual([preset.id, "username"]);
        if (role === "secretAccessKey") expect([preset.id, autofillOf(field, false)]).toEqual([preset.id, "current-password"]);
        if (role === "sessionToken") expect(["new-password", "off"]).toContain(autofillOf(field, false));
      }
    }
  });

  it("Unlock asks for the current password of the Coffer account, in a form", async () => {
    const { container } = render(<UnlockScreen reason="start" onUnlocked={vi.fn()} onUseOther={vi.fn()} onNothingSaved={vi.fn()} onStopTransfers={vi.fn()} onForget={() => Promise.resolve()} />);
    const passphrase = input("Passphrase");
    expect(passphrase.autocomplete).toBe("current-password");
    const owner = container.querySelector<HTMLInputElement>('input[autocomplete="username"]');
    expect(owner?.value).toBe("Coffer");
    expect(owner?.form).toBe(passphrase.form);
    expect(passphrase.form).not.toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });
});
