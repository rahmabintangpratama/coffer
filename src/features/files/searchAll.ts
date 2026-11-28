/**
 * "Search all of {bucket}" (AC-23.6): a scan of the keys under the connection root with no
 * delimiter, names only, capped. These helpers are pure so the rules are tested without S3.
 */
import type { ObjectInfo } from "@/lib/s3/list-all";
import { fileKindOf, nameOf } from "@/lib/s3/keys";
import type { Item } from "./model";

/** AC-23.6: the scan stops after this many keys and says the results may be incomplete. */
export const SCAN_CAP = 100_000;

/** Whether a key takes part: under the root, and, unless hidden files are shown, with no segment starting with "." (that covers `.coffer-trash/`). */
export function searchable(key: string, root: string, showHidden: boolean): boolean {
  if (!key.startsWith(root) || key === root) return false;
  if (showHidden) return true;
  return !key.slice(root.length).split("/").some((segment) => segment.startsWith("."));
}

/**
 * The scanned objects whose own name (last segment) contains the query, case-insensitive, as the rows the file list draws.
 * A key ending in "/" is a folder's own placeholder.
 */
export function matchingItems(objects: readonly ObjectInfo[], root: string, query: string, showHidden: boolean): Item[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [];
  return objects.flatMap((object): Item[] => {
    if (!searchable(object.key, root, showHidden)) return [];
    const folder = object.key.endsWith("/");
    const name = nameOf(object.key);
    if (!name.toLowerCase().includes(needle)) return [];
    if (folder) return [{ kind: "folder", key: object.key, name }];
    return [{ kind: "file", key: object.key, name, size: object.size, lastModified: object.lastModified ?? "", etag: object.etag, contentType: "", fileKind: fileKindOf(name) }];
  });
}
