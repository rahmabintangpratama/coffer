import { useState } from "react";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { Field, PasswordOwner, TextInput } from "@/components/Field";
import { t, type CopyKey } from "@/lib/i18n";
import { isStrongPassphrase, passphraseProblem } from "@/lib/storage/crypto";
import { UnreadableRecordError, vault, WrongPassphraseError } from "@/lib/storage/vault";

/**
 * Change passphrase (FR-101): the current one, the new one twice. The body unmounts on close, so nothing typed outlives
 * the dialog, and it cannot be closed while the records are being sealed again.
 */
export function ChangePassphraseDialog({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const [working, setWorking] = useState(false);
  return (
    <Dialog open={open} onClose={() => { if (!working) onClose(); }} title={t("sec.change")} closeLabel={t("act.close")}>
      {open && <ChangeForm working={working} setWorking={setWorking} onClose={onClose} onChanged={onChanged} />}
    </Dialog>
  );
}

type Failure = "wrong" | "unreadable" | "failed";
const failureCopy: Record<Exclude<Failure, "wrong">, CopyKey> = { unreadable: "sec.changeForm.unreadable", failed: "sec.changeForm.failed" };

function ChangeForm({ working, setWorking, onClose, onChanged }: { working: boolean; setWorking: (working: boolean) => void; onClose: () => void; onChanged: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const short = next !== "" && passphraseProblem(next) !== null;
  const differs = again !== "" && again !== next;
  const ready = current !== "" && next !== "" && !short && again === next;

  const submit = async () => {
    if (!ready || working) return;
    setWorking(true);
    setFailure(null);
    try {
      await vault.changePassphrase(current, next);
      onClose();
      onChanged();
    } catch (error) {
      setFailure(error instanceof WrongPassphraseError ? "wrong" : error instanceof UnreadableRecordError ? "unreadable" : "failed");
    } finally {
      setWorking(false);
    }
  };

  const input = { type: "password", autoCapitalize: "none", spellCheck: false } as const;
  return (
    <form
      data-component="ChangePassphrase"
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="text-base">{t("sec.changeForm.body")}</p>
      <PasswordOwner name={t("app.name")} />
      <Field label={t("sec.changeForm.current")} error={failure === "wrong" ? t("sec.changeForm.wrong") : undefined}>
        <TextInput {...input} name="current-passphrase" value={current} autoComplete="current-password" onChange={(event) => { setCurrent(event.target.value); setFailure(null); }} />
      </Field>
      <Field label={t("sec.changeForm.next")} error={short ? t("ob.save.tooShort") : undefined} hint={!short && isStrongPassphrase(next) ? t("ob.save.strong") : undefined}>
        <TextInput {...input} name="new-passphrase" value={next} autoComplete="new-password" onChange={(event) => { setNext(event.target.value); }} />
      </Field>
      <Field label={t("sec.changeForm.again")} error={differs ? t("sec.changeForm.mismatch") : undefined}>
        <TextInput {...input} name="repeat-passphrase" value={again} autoComplete="new-password" onChange={(event) => { setAgain(event.target.value); }} />
      </Field>
      <p className="text-sm text-fg-muted">{t("ob.save.nofix")}</p>
      {failure !== null && failure !== "wrong" && <p role="alert" className="text-sm text-danger-fg">{t(failureCopy[failure])}</p>}
      <div className="flex flex-col-reverse gap-2 @md:flex-row @md:justify-end">
        <Button variant="secondary" disabled={working} onClick={onClose}>{t("act.cancel")}</Button>
        <Button type="submit" variant="primary" loading={working} disabled={!ready}>{t("sec.changeForm.cta")}</Button>
      </div>
    </form>
  );
}
