import { discardOperation, forgetQueued, resumeOperation } from "@/features/operations";
import { cancelConnectionTransfers, countConnectionTransfers } from "@/features/transfers";
import type { AbortSummary } from "@/lib/s3";
import type { ConnectionRemoval, RemovalPlan } from "@/features/vault";
import { t } from "@/lib/i18n";
import { tabSync } from "@/lib/storage/tabsync";
import type { ConnectionSummary } from "@/lib/types";
import { useLeftover } from "./leftover";
import { queryClient } from "./query";
import { useSession } from "./session";
import { notifyToast } from "./toast";

/** How long Remove waits for a stopped transfer to give back its lease, which is after it aborted its upload at the provider. */
const SETTLE_MS = 5000;

const hooks = (connection: ConnectionSummary) => ({
  notify: notifyToast,
  onChanged: () => { void queryClient.resetQueries({ queryKey: ["list", connection.id] }); },
});

/**
 * The records are gone and some uploads may not be (SE-12). Where the app stays open this is a notice; where removing the
 * open connection ends the session, the screen that follows says it.
 */
function sayUploadsLeft(removed: ConnectionSummary): void {
  const { connection, editing } = useSession.getState();
  if (editing === null && connection?.id === removed.id) useLeftover.getState().report();
  else notifyToast(t("app.uploadsLeft"));
}

async function inspect(connection: ConnectionSummary): Promise<RemovalPlan> {
  const [{ dataOf }, { journalStore }, { recoverEntries }] = await Promise.all([
    import("@/lib/storage/connection-data"),
    import("@/lib/storage/journal-store"),
    import("@/lib/storage/journal-recovery"),
  ]);
  // A running entry with no live lock was cut off: it is interrupted and can be resumed or discarded, as on load.
  const recovered = await recoverEntries(journalStore, (entry) => entry.connectionId === connection.id);
  const unfinished = recovered.filter(({ entry }) => entry.status === "running" || entry.status === "interrupted" || entry.status === "paused");
  const data = await dataOf(connection.id);
  return { unfinished, transfers: countConnectionTransfers(connection.id), uploads: data.uploads.length, starred: data.starred, recent: data.recent };
}

/**
 * Remove a connection (OQ-37, C-55). It only changes data in this browser; bucket data is never touched. In order: stop
 * the connection's running and queued transfers, abort its incomplete multipart uploads at the provider (best effort),
 * delete its journal, upload, Starred and Recent rows, then delete the saved profile and lock the other tabs. Other
 * connections and the vault passphrase are not touched. The caller has checked that no move or copy is unfinished.
 */
async function remove(connection: ConnectionSummary): Promise<AbortSummary> {
  const [{ vault }, { dataOf, purgeConnectionData }, { abortStoredUploads }] = await Promise.all([
    import("@/lib/storage/vault"),
    import("@/lib/storage/connection-data"),
    import("@/lib/s3"),
  ]);
  forgetQueued(connection.id);
  cancelConnectionTransfers(connection.id);
  vault.stopLeases({ includeWaiting: true, connectionId: connection.id });
  // A stopped transfer aborts its own upload and deletes its record before it lets go of the lease.
  await vault.leasesSettled(SETTLE_MS, connection.id);
  const { uploads } = await dataOf(connection.id);
  // One recorded at another endpoint cannot be aborted with this one: asking there would answer "already gone".
  const reachable = uploads.filter((record) => record.endpoint === connection.endpoint);
  const asked = await abortStoredUploads(connection, reachable);
  const summary = { aborted: asked.aborted, failed: asked.failed + uploads.length - reachable.length };
  await purgeConnectionData(connection.id);
  await vault.remove(connection.id);
  // Another tab may still hold this connection's keys, and would go on writing its lists (AC-11.4).
  tabSync().post({ type: "lock", stop: false });
  queryClient.removeQueries({ predicate: (query) => query.queryKey[1] === connection.id });
  if (summary.failed > 0) sayUploadsLeft(connection);
  return summary;
}

export const connectionRemoval: ConnectionRemoval = {
  inspect,
  resume: (connection, entry) => { resumeOperation(connection, entry, hooks(connection)); },
  discard: discardOperation,
  remove,
};
