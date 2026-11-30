import { heldUploadIds, tryUploadLock } from "@/lib/storage/locks";
import { continueUpload, startUploads } from "./queue";
import { type PausedUpload, useTransfers } from "./store";

/**
 * `Choose file` on a paused upload (AC-42.2, AC-42.3): the file must be the one the upload was started from, and nothing
 * is sent otherwise. An upload another tab is running is refused (AC-42.6); one that has meanwhile been finished or
 * discarded just leaves the panel.
 */
export async function resumePaused(row: PausedUpload, file: File): Promise<void> {
  const store = useTransfers.getState();
  const [{ checkFile }, { uploadStore }] = await Promise.all([import("@/lib/s3"), import("@/lib/storage/uploads")]);
  // A file that cannot be read is not the file as it was.
  const match = await checkFile(row.record, file).catch(() => "other" as const);
  if (match !== "same") {
    store.patchPaused(row.id, match === "changed" ? "changed" : "mismatch", match === "changed" ? file : undefined);
    return;
  }
  const record = await uploadStore.get(row.id);
  if (!record) {
    store.removePaused(row.id);
    return;
  }
  if ((await heldUploadIds())?.has(row.id) === true) {
    store.patchPaused(row.id, "busy");
    return;
  }
  store.removePaused(row.id);
  continueUpload(row.connection, record, file);
}

/** `Discard` (AC-42.4): abort at the provider, then forget the record. The row stays, with the reason, when that fails. */
export async function discardPaused(row: PausedUpload): Promise<void> {
  await discard(row);
}

/**
 * `Start over` on a file with other content (AC-42.14): the old upload is discarded and the chosen file is uploaded from
 * the beginning under the same key. Nothing is sent when the old one cannot be discarded.
 */
export async function startOverPaused(row: PausedUpload): Promise<void> {
  const file = row.chosen;
  if (file && (await discard(row))) startUploads(row.connection, [{ key: row.record.key, name: row.name, file }], row.folder);
}

/** True when the upload is gone from the provider and from this browser. */
async function discard(row: PausedUpload): Promise<boolean> {
  const store = useTransfers.getState();
  const [{ abortStoredUploads }, { uploadStore }] = await Promise.all([import("@/lib/s3"), import("@/lib/storage/uploads")]);
  const result = await tryUploadLock(row.id, async () => {
    const record = await uploadStore.get(row.id);
    if (!record) return true;
    const summary = await abortStoredUploads(row.connection, [record]);
    if (summary.failed > 0) return false;
    await uploadStore.delete(row.id);
    return true;
  });
  const gone = result.ran && result.value;
  if (!result.ran) store.patchPaused(row.id, "busy");
  else if (result.value) store.removePaused(row.id);
  else store.patchPaused(row.id, "discardFailed");
  return gone;
}
