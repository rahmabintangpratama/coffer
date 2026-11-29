import { useCallback, useState } from "react";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { Field, PasswordInput, PasswordOwner } from "@/components/Field";
import { t, type CopyKey } from "@/lib/i18n";
import { isStrongPassphrase, passphraseProblem } from "@/lib/storage/crypto";
import { onLocked, UnreadableRecordError, vault, WrongPassphraseError } from "@/lib/storage/vault";
import type { ConnectionSummary } from "@/lib/types";
import type { RemovalPlan } from "./ConnectionsSettings";
import { RemovalSummary } from "./RemovalSummary";

/**
 * Change passphrase (FR-101): the current one, the new one twice. The body unmounts on close, so nothing typed outlives
 * the dialog, and it cannot be closed while the records are being sealed again.
 */
export function ChangePassphraseDialog({ open, onClose, ...form }: { open: boolean; onClose: () => void; onChanged: () => void; removal: Removal }) {
  const [working, setWorking] = useState(false);
  return (
    <Dialog open={open} onClose={() => { if (!working) onClose(); }} title={t("sec.change")} closeLabel={t("act.close")}>
      {open && <ChangeForm {...form} working={working} setWorking={setWorking} onClose={onClose} />}
    </Dialog>
  );
}

/**
 * Taking a saved connection out of this browser (C-55): what would go, then the removal; "blocked" while it has an
 * unfinished move, "leaving" when it was the open one and the app is replacing this screen.
 */
export interface Removal {
  inspect: (connection: ConnectionSummary) => Promise<RemovalPlan>;
  remove: (connection: ConnectionSummary) => Promise<"removed" | "blocked" | "leaving">;
}

type Failure = "wrong" | "failed" | { unreadable: ConnectionSummary };

function ChangeForm({ working, setWorking, onClose, onChanged, removal }: { working: boolean; setWorking: (working: boolean) => void; onClose: () => void; onChanged: () => void; removal: Removal }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [removed, setRemoved] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<CopyKey | null>(null);
  /** Set while the removal of the connection in the way waits to be confirmed. */
  const [plan, setPlan] = useState<RemovalPlan | null>(null);
  const takeFocus = useCallback((button: HTMLButtonElement | null) => { button?.focus(); }, []);
  const short = next !== "" && passphraseProblem(next) !== null;
  const differs = again !== "" && again !== next;
  const ready = current !== "" && next !== "" && !short && again === next;

  const submit = async () => {
    if (!ready || working) return;
    setWorking(true);
    setFailure(null);
    setRemoved(null);
    try {
      await vault.changePassphrase(current, next);
      onClose();
      onChanged();
    } catch (error) {
      const unreadable = error instanceof UnreadableRecordError ? error.connections[0] : undefined;
      setFailure(error instanceof WrongPassphraseError ? "wrong" : unreadable ? { unreadable } : "failed");
    } finally {
      setWorking(false);
    }
  };

  /** Read what would go and ask (AC-102.5); nothing is removed here. */
  const review = async (connection: ConnectionSummary) => {
    setWorking(true);
    setRefusal(null);
    try {
      const found = await removal.inspect(connection);
      if (found.unfinished.length > 0) setRefusal("sec.changeForm.removeBlocked");
      else setPlan(found);
    } catch {
      setRefusal("sec.changeForm.removeFailed");
    } finally {
      setWorking(false);
    }
  };

  const remove = async (connection: ConnectionSummary) => {
    setWorking(true);
    try {
      const outcome = await removal.remove(connection);
      // The session is ending: the confirmation stays, busy, until the next screen replaces it. Drawing the form again
      // would only flash it (AC-101.11).
      if (outcome === "leaving") return;
      if (outcome === "blocked") setRefusal("sec.changeForm.removeBlocked");
      else {
        setFailure(null);
        setRemoved(connection.name);
      }
    } catch {
      setRefusal("sec.changeForm.removeFailed");
    }
    setPlan(null);
    setWorking(false);
  };

  // The change was refused because of one connection (AC-101.8): name it and offer to take it out, or to stop.
  if (typeof failure === "object" && failure !== null) {
    const { unreadable } = failure;
    const actions = "flex flex-col-reverse gap-2 @md:flex-row @md:justify-end";
    // Cancel has the focus in both steps and a second click of a double click does nothing, so one slip removes nothing.
    if (plan !== null) {
      return (
        <div key="confirm" data-component="ChangePassphraseRemove" className="flex flex-col gap-4">
          <p className="text-base font-medium">{t("conn.removeTitle", { name: unreadable.name })}</p>
          <RemovalSummary plan={plan} />
          <div className={actions}>
            <Button ref={takeFocus} variant="secondary" disabled={working} onClick={() => { setPlan(null); }}>{t("act.cancel")}</Button>
            <Button variant="danger" loading={working} onClick={(event) => { if (event.detail <= 1) void remove(unreadable); }}>{t("conn.remove")}</Button>
          </div>
        </div>
      );
    }
    return (
      <div key="refused" data-component="ChangePassphraseRefused" className="flex flex-col gap-4">
        <p role="alert" className="text-base">{t("sec.changeForm.unreadable", { name: unreadable.name })}</p>
        <p className="text-sm text-fg-muted">{t("sec.changeForm.removeNote")}</p>
        {refusal !== null && <p role="alert" className="text-sm text-danger-fg">{t(refusal, { name: unreadable.name })}</p>}
        <div className={actions}>
          <Button ref={takeFocus} variant="secondary" disabled={working} onClick={onClose}>{t("act.cancel")}</Button>
          <Button variant="danger-tonal" loading={working} onClick={() => void review(unreadable)}>{t("sec.changeForm.remove")}</Button>
        </div>
      </div>
    );
  }

  const input = { toggleLabel: t("ob.toggle.passphrase"), hideOn: onLocked, autoCapitalize: "none", spellCheck: false } as const;
  return (
    <form
      data-component="ChangePassphrase"
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {removed !== null && <p role="status" className="text-base">{t("sec.changeForm.removed", { name: removed })}</p>}
      <p className="text-base">{t("sec.changeForm.body")}</p>
      <PasswordOwner name={t("app.name")} />
      <Field label={t("sec.changeForm.current")} error={failure === "wrong" ? t("sec.changeForm.wrong") : undefined}>
        <PasswordInput {...input} name="current-passphrase" value={current} autoComplete="current-password" onChange={(event) => { setCurrent(event.target.value); setFailure(null); }} />
      </Field>
      <Field label={t("sec.changeForm.next")} error={short ? t("ob.save.tooShort") : undefined} hint={!short && isStrongPassphrase(next) ? t("ob.save.strong") : undefined}>
        <PasswordInput {...input} name="new-passphrase" value={next} autoComplete="new-password" onChange={(event) => { setNext(event.target.value); }} />
      </Field>
      <Field label={t("sec.changeForm.again")} error={differs ? t("sec.changeForm.mismatch") : undefined}>
        <PasswordInput {...input} name="repeat-passphrase" value={again} autoComplete="new-password" onChange={(event) => { setAgain(event.target.value); }} />
      </Field>
      <p className="text-sm text-fg-muted">{t("ob.save.nofix")}</p>
      {failure === "failed" && <p role="alert" className="text-sm text-danger-fg">{t("sec.changeForm.failed")}</p>}
      <div className="flex flex-col-reverse gap-2 @md:flex-row @md:justify-end">
        <Button variant="secondary" disabled={working} onClick={onClose}>{t("act.cancel")}</Button>
        <Button type="submit" variant="primary" loading={working} disabled={!ready}>{t("sec.changeForm.cta")}</Button>
      </div>
    </form>
  );
}
