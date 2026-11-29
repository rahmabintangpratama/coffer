/**
 * What this session knows about whole buckets (FR-23): the full listing a bucket search
 * collected, and how many objects the last full listing counted. Memory only, never
 * stored on the device, and dropped on lock like every other name from the bucket.
 */
import { vault } from "@/lib/storage/vault";
import type { ConnectionSummary } from "@/lib/types";
import type { ObjectInfo } from "./list-all";

export interface BucketListing {
  objects: readonly ObjectInfo[];
  /** The listing stopped at the cap, so names may be missing. */
  capped: boolean;
}

/** Buckets with fewer objects than this are prefetched and searched as the person types (AC-23.8, AC-23.15): at most five listing requests. */
export const SMALL_BUCKET_BELOW = 5000;

/** A listing older than this still answers a search, and is read again behind the results (AC-23.9). */
export const LISTING_TTL_MS = 5 * 60_000;

const listings = new Map<string, { bucket: string; listing: BucketListing; readAt: number }>();
const counts = new Map<string, number>();
const changes = new Map<string, number>();

/** One scope per connection root: an edit of the server, bucket or start folder is another scope. */
export const scopeOf = (connection: ConnectionSummary): string =>
  [connection.id, connection.endpoint, connection.bucket ?? "", connection.prefix ?? ""].join("\n");

export const cachedListing = (scope: string): BucketListing | undefined => listings.get(scope)?.listing;
/** When the cached listing was read, in ms (AC-23.13). */
export const listingReadAt = (scope: string): number | undefined => listings.get(scope)?.readAt;

/** An object turned out to be gone (AC-23.14): the cached listing forgets it, and keeps its age. */
export function dropFromListing(scope: string, key: string): void {
  const entry = listings.get(scope);
  if (entry) listings.set(scope, { ...entry, listing: { ...entry.listing, objects: entry.listing.objects.filter((object) => object.key !== key) } });
}

export function listingIsStale(scope: string): boolean {
  const entry = listings.get(scope);
  return entry !== undefined && Date.now() - entry.readAt > LISTING_TTL_MS;
}

/** How often Coffer has changed this bucket. A listing read across a change is not kept. */
export const changesTo = (bucket: string): number => changes.get(bucket) ?? 0;

export function keepListing(scope: string, bucket: string, listing: BucketListing, since: number): void {
  if (changesTo(bucket) === since) listings.set(scope, { bucket, listing, readAt: Date.now() });
}

/** Coffer wrote to or deleted from the bucket. The object counts stay: they are only used as a size estimate. */
export function bucketChanged(bucket: string): void {
  changes.set(bucket, changesTo(bucket) + 1);
  for (const [scope, entry] of listings) if (entry.bucket === bucket) listings.delete(scope);
}

export const noteCount = (scope: string, count: number): void => { counts.set(scope, count); };
/** The objects under the scope at the last full listing, or undefined when none was made this session. */
export const knownCount = (scope: string): number | undefined => counts.get(scope);

export function clearInventory(): void {
  listings.clear();
  counts.clear();
}

vault.onLock(clearInventory);
