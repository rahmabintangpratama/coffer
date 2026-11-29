import { t } from "@/lib/i18n";
import { vault } from "@/lib/storage/vault";
import type { ConnectionSummary } from "@/lib/types";
import { useSession } from "./session";
import { useToasts } from "./toast";

/** What the app does once an edited connection is saved (AC-11.6). */
export async function finishEdit(before: ConnectionSummary, { connection: next, oldRemoved }: { connection: ConnectionSummary; oldRemoved: boolean }): Promise<void> {
  const saved = await vault.saved().catch(() => null);
  const session = useSession.getState();
  if (saved) session.setSaved(saved);
  const follows = session.connection?.id === before.id;
  // A lock that arrived while the save finished wins: connect() would end it with no keys behind it. The edited
  // connection is only noted, so Unlock opens it, and no notice puts its name back on screen.
  if (session.locked) {
    if (follows) useSession.setState({ connection: next });
  } else {
    useToasts.getState().push({ message: t(oldRemoved ? "conn.edited" : "conn.editedOldKept", { name: next.name }) });
    // The open connection follows its edit; another one stays open as it was.
    if (follows) session.connect(next);
  }
  session.stopEditing();
}
