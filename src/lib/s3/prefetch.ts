import type { S3Client } from "@aws-sdk/client-s3";
import { vault } from "@/lib/storage/vault";
import type { ConnectionSummary } from "@/lib/types";
import { cachedListing, changesTo, keepListing, knownCount, noteCount, scopeOf, SMALL_BUCKET_BELOW } from "./inventory";
import { listUnder, type ObjectInfo } from "./list-all";

/** The most listing requests a prefetch makes: enough for a small bucket at 1,000 keys a page. */
const PAGES = SMALL_BUCKET_BELOW / 1000;

/**
 * Read the whole listing ahead of the first search, for a small bucket only (AC-23.15). A bucket that reaches the limit
 * is left alone: nothing partial is kept or counted. It is a convenience, so a failure is silent; the search reports its own.
 */
export async function prefetchListing(client: S3Client, connection: ConnectionSummary, signal: AbortSignal): Promise<void> {
  const bucket = connection.bucket ?? "";
  const scope = scopeOf(connection);
  if (bucket === "" || cachedListing(scope) !== undefined || (knownCount(scope) ?? 0) >= SMALL_BUCKET_BELOW) return;
  const since = changesTo(bucket);
  // A lock drops every name from the bucket, so what is still on its way is not kept either.
  let locked = false;
  const unsubscribe = vault.onLock(() => { locked = true; });
  const ended = () => locked || signal.aborted;
  try {
    let objects: ObjectInfo[] = [];
    for await (const page of listUnder(client, { bucket, prefix: connection.prefix ?? "", signal, maxPages: PAGES })) {
      if (ended()) return;
      objects = objects.concat(page);
      if (objects.length >= SMALL_BUCKET_BELOW) return;
    }
    if (ended()) return;
    keepListing(scope, bucket, { objects, capped: false }, since);
    noteCount(scope, objects.length);
  } catch {
    // Offline, refused or cancelled: the first search reads the bucket itself.
  } finally {
    unsubscribe();
  }
}
