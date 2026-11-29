import type { FileKind, RecentItem, StarredItem } from "@/lib/types";
import { sharedDb } from "./db";

/**
 * Starred (FR-80) and Recent (FR-81): local lists in IndexedDB, keyed by connection, bucket
 * and object key. Nothing here is read from or written to the bucket; "Forget this device"
 * and removing the connection clear them (AC-81.3, C-55).
 */

/** AC-81 edge case: Recent keeps the 50 latest per connection. */
export const RECENT_LIMIT = 50;

/**
 * The mark in the `meta` store that names the latest clear of a connection's Recent: its id and a random token, never a
 * name from a bucket. An Undo applies only while its token is there (AC-81.8); a removal deletes the mark.
 */
export const clearedMark = (connectionId: string): string => `recent-cleared:${connectionId}`;

const range = (connectionId: string, bucket: string) => IDBKeyRange.bound([connectionId, bucket], [connectionId, bucket, []]);

export async function listStarred(connectionId: string, bucket: string): Promise<StarredItem[]> {
  const items = await (await sharedDb()).getAll("starred", range(connectionId, bucket));
  return items.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
}

export async function addStars(items: readonly Omit<StarredItem, "addedAt">[], now: Date = new Date()): Promise<void> {
  const tx = (await sharedDb()).transaction("starred", "readwrite");
  await Promise.all([...items.map((item) => tx.store.put({ ...item, addedAt: now.toISOString() })), tx.done]);
}

export async function removeStars(connectionId: string, bucket: string, keys: readonly string[]): Promise<void> {
  const tx = (await sharedDb()).transaction("starred", "readwrite");
  await Promise.all([...keys.map((key) => tx.store.delete([connectionId, bucket, key])), tx.done]);
}

/**
 * AC-80.2: after a move or rename through Coffer the stars under `source` follow to `target`;
 * after a trash (`target` null) they are removed. A folder source ends in "/" and carries
 * the stars of everything under it.
 */
export async function followStars(connectionId: string, bucket: string, source: string, target: string | null): Promise<void> {
  const tx = (await sharedDb()).transaction("starred", "readwrite");
  const work: Promise<unknown>[] = [];
  for (const item of await tx.store.getAll(range(connectionId, bucket))) {
    const hit = source.endsWith("/") ? item.key.startsWith(source) : item.key === source;
    if (!hit) continue;
    work.push(tx.store.delete([connectionId, bucket, item.key]));
    if (target !== null) work.push(tx.store.put({ ...item, key: target + item.key.slice(source.length) }));
  }
  await Promise.all([...work, tx.done]);
}

const newestFirst = (items: RecentItem[]): RecentItem[] => items.sort((a, b) => b.openedAt.localeCompare(a.openedAt));

/** AC-81.7: the cap holds on read too, for rows that did not come through a write here. */
export async function listRecent(connectionId: string, bucket: string): Promise<RecentItem[]> {
  const items = await (await sharedDb()).getAll("recent", range(connectionId, bucket));
  return newestFirst(items).slice(0, RECENT_LIMIT);
}

/**
 * Write rows and drop the oldest of each connection past the limit, in one transaction. With `undo`, nothing is written
 * unless that is still the connection's latest clear.
 */
async function putRecent(items: readonly RecentItem[], undo?: { connectionId: string; token: string }): Promise<void> {
  const tx = (await sharedDb()).transaction(["recent", "meta"], "readwrite");
  const store = tx.objectStore("recent");
  const latest = undo ? (await tx.objectStore("meta").get(clearedMark(undo.connectionId)))?.value : undefined;
  const wanted = undo && latest !== undo.token ? [] : items;
  await Promise.all(wanted.map((item) => store.put(item)));
  for (const connectionId of new Set(wanted.map((item) => item.connectionId))) {
    const all = newestFirst(await store.getAll(IDBKeyRange.bound([connectionId], [connectionId, []])));
    await Promise.all(all.slice(RECENT_LIMIT).map((old) => store.delete([old.connectionId, old.bucket, old.key])));
  }
  await tx.done;
}

/** AC-81.1: a file opened in Preview goes to the top of Recent; past the limit the oldest drop. */
export async function recordRecent(item: { connectionId: string; bucket: string; key: string; name: string; fileKind: FileKind }, now: Date = new Date()): Promise<void> {
  await putRecent([{ ...item, openedAt: now.toISOString() }]);
}

/** AC-81.6: take entries out of the list. Returns the ones that were there. */
export async function removeRecent(connectionId: string, bucket: string, keys: readonly string[]): Promise<RecentItem[]> {
  const tx = (await sharedDb()).transaction("recent", "readwrite");
  const found: RecentItem[] = [];
  for (const key of keys) {
    const item = await tx.store.get([connectionId, bucket, key]);
    if (!item) continue;
    found.push(item);
    await tx.store.delete([connectionId, bucket, key]);
  }
  await tx.done;
  return found;
}

/** What a clear took out, for its Undo. */
export interface ClearedRecent {
  connectionId: string;
  items: RecentItem[];
  /** Which clear it was. */
  token: string;
}

/** AC-81.5: empty the list of one connection and bucket. Returns what was removed, for Undo. */
export async function clearRecent(connectionId: string, bucket: string): Promise<ClearedRecent> {
  const tx = (await sharedDb()).transaction(["recent", "meta"], "readwrite");
  const token = crypto.randomUUID();
  const items = await tx.objectStore("recent").getAll(range(connectionId, bucket));
  await tx.objectStore("meta").put({ key: clearedMark(connectionId), value: token });
  await tx.objectStore("recent").delete(range(connectionId, bucket));
  await tx.done;
  return { connectionId, items, token };
}

/**
 * Undo of a clear: the same entries with their times. Anything opened since stays, within the limit. It does nothing
 * after a later clear, a removal of the connection or Forget this device, also from another tab (AC-81.8).
 */
export async function restoreRecent(cleared: ClearedRecent): Promise<void> {
  await putRecent(cleared.items, cleared);
}

/**
 * Edit connection (AC-11.6): copy the Starred and Recent rows for keys of `bucket` under `prefix` from one connection id
 * to another, in one transaction. The caller has checked that both ids reach the same bucket on the same server. The
 * old rows stay until the old connection is removed. Returns how many rows were (or, without `to`, would be) copied.
 */
export async function carryLibrary(from: string, bucket: string, prefix: string, to?: string): Promise<{ starred: number; recent: number }> {
  const tx = (await sharedDb()).transaction(["starred", "recent"], "readwrite");
  const work: Promise<unknown>[] = [];
  const own = range(from, bucket);
  const stars = (await tx.objectStore("starred").getAll(own)).filter((item) => item.key.startsWith(prefix));
  const recent = (await tx.objectStore("recent").getAll(own)).filter((item) => item.key.startsWith(prefix));
  if (to !== undefined) {
    for (const item of stars) work.push(tx.objectStore("starred").put({ ...item, connectionId: to }));
    for (const item of recent) work.push(tx.objectStore("recent").put({ ...item, connectionId: to }));
  }
  await Promise.all([...work, tx.done]);
  return { starred: stars.length, recent: recent.length };
}
