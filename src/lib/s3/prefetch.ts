import type { S3Client } from "@aws-sdk/client-s3";
import { vault } from "@/lib/storage/vault";
import type { ConnectionSummary } from "@/lib/types";
import { cachedListing, changesTo, keepListing, knownCount, noteCount, scopeOf, SMALL_BUCKET_BELOW } from "./inventory";
import { listUnder, type ObjectInfo } from "./list-all";

/** The most listing requests prefetches make for one opened connection: enough to read a small bucket once. */
export const PREFETCH_REQUESTS = SMALL_BUCKET_BELOW / 1000;

const spent = new Map<string, number>();
const reading = new Set<string>();

/** A connection was opened (or unlocked): its budget starts again. */
export const connectionOpened = (scope: string): void => { spent.delete(scope); };

/**
 * Read the whole listing ahead of a search (AC-23.15), only for a bucket whose object count is known and small: an
 * unknown count reads nothing, and Enter searches as ever. Requests count against the connection's budget, so a bucket
 * that has grown, or one that keeps changing, cannot go on costing. Nothing partial is kept. It is a convenience, so a
 * failure is silent; the search reports its own. True when a listing was kept.
 */
export async function prefetchListing(client: S3Client, connection: ConnectionSummary, signal: AbortSignal): Promise<boolean> {
  const bucket = connection.bucket ?? "";
  const scope = scopeOf(connection);
  const known = knownCount(scope);
  const left = PREFETCH_REQUESTS - (spent.get(scope) ?? 0);
  if (bucket === "" || known === undefined || known >= SMALL_BUCKET_BELOW || cachedListing(scope) !== undefined || reading.has(scope)) return false;
  // A listing that cannot be finished within the budget is not started.
  if (left < Math.max(1, Math.ceil(known / 1000))) return false;
  const since = changesTo(bucket);
  // A lock drops every name from the bucket, so what is still on its way is not kept either.
  let locked = false;
  const unsubscribe = vault.onLock(() => { locked = true; });
  const ended = () => locked || signal.aborted;
  reading.add(scope);
  try {
    let objects: ObjectInfo[] = [];
    const onRequest = () => { spent.set(scope, (spent.get(scope) ?? 0) + 1); };
    for await (const page of listUnder(client, { bucket, prefix: connection.prefix ?? "", signal, maxPages: left, onRequest })) {
      if (ended()) return false;
      objects = objects.concat(page);
      if (objects.length >= SMALL_BUCKET_BELOW) return false;
    }
    if (ended()) return false;
    keepListing(scope, bucket, { objects, capped: false }, since);
    noteCount(scope, objects.length);
    return cachedListing(scope) !== undefined;
  } catch {
    // Offline, refused, cancelled or out of budget: the first search reads the bucket itself.
    return false;
  } finally {
    reading.delete(scope);
    unsubscribe();
  }
}
