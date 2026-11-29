import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useTransfers, useUpload } from "@/features/transfers";
import { t } from "@/lib/i18n";
import type { ConnectionSummary } from "@/lib/types";
import { NewFolderDialog } from "./NewFolderDialog";
import { NewMenu } from "./NewMenu";
import { pathFromPrefix } from "./model";
import { useListing } from "./useListing";
import { useNavSlot } from "./useNavSlot";

type Notify = (message: string, action?: { label: string; run: () => void }) => void;

/** The folder dialog over the connection root: its names are read only once it is asked for. */
function RootFolderDialog({ connection, onClose, onCreate }: { connection: ConnectionSummary; onClose: () => void; onCreate: (name: string) => Promise<void> }) {
  const listing = useListing(connection, connection.prefix ?? "");
  const names = new Set(listing.items.filter((item) => item.kind === "folder").map((item) => item.name));
  return <NewFolderDialog open onClose={onClose} parentPrefix={connection.prefix ?? ""} existingNames={names} onCreate={onCreate} />;
}

/** New on Home (AC-22.10): from 768 px, in the navigation, it creates in the connection root. */
export function HomeCreate({ connection, notify }: { connection: ConnectionSummary; notify: Notify }) {
  const writable = connection.access === "readWrite";
  const nav = useNavSlot(writable);
  const hasTransfers = useTransfers((state) => state.transfers.length + state.interrupted.length + state.operations.length > 0);
  const queryClient = useQueryClient();
  const [folderOpen, setFolderOpen] = useState(false);
  const bucket = connection.bucket ?? "";
  const root = connection.prefix ?? "";
  const reload = () => { void queryClient.resetQueries({ queryKey: ["list", connection.id] }); };
  const { upload, dialog } = useUpload({ connection, folderPrefix: root, folderName: bucket, notify, onUploaded: reload });
  const create = async (name: string) => {
    const { clientFor, putFolder } = await import("@/lib/s3");
    await putFolder(clientFor(connection), { bucket, key: `${root}${name}/` });
    reload();
    notify(t("toast.folderCreated", { name }), { label: t("kb.open"), run: () => { window.location.hash = pathFromPrefix(`${name}/`); } });
  };
  if (!writable || !nav.slot) return null;
  return (
    <>
      {createPortal(<NewMenu onNewFolder={() => { setFolderOpen(true); }} onFiles={(candidates) => void upload(candidates)} raised={hasTransfers} place={nav.place} />, nav.slot)}
      {dialog}
      {folderOpen && <RootFolderDialog connection={connection} onClose={() => { setFolderOpen(false); }} onCreate={create} />}
    </>
  );
}
