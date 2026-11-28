/**
 * "Search all of {bucket}" (AC-23.6): a scan of the keys under the connection root with no
 * delimiter, names only, capped. These helpers are pure so the rules are tested without S3.
 */
import type { ObjectInfo } from "@/lib/s3/list-all";
import { fileKindOf, nameOf, trashPrefixOf } from "@/lib/s3/keys";
import type { Item } from "./model";

/** AC-23.6: the scan stops after this many keys and says the results may be incomplete. */
export const SCAN_CAP = 100_000;

/** Whether a key takes part: under the root, and, unless hidden files are shown, with no segment starting with "." (that covers `.coffer-trash/`). */
export function searchable(key: string, root: string, showHidden: boolean): boolean {
  if (!key.startsWith(root) || key === root) return false;
  if (showHidden) return true;
  return !key.slice(root.length).split("/").some((segment) => segment.startsWith("."));
}

/** The folders a key is in below the root, outermost first: `a/b/c.txt` is in `a/` and `a/b/`. A placeholder `a/b/` is in itself. */
function* foldersOf(key: string, root: string): Generator<{ key: string; name: string }> {
  let start = root.length;
  for (let end = key.indexOf("/", start); end !== -1; end = key.indexOf("/", start)) {
    yield { key: key.slice(0, end + 1), name: key.slice(start, end) };
    start = end + 1;
  }
}

/**
 * What the scan found whose own name (last segment) contains the query, case-insensitive, as the rows the file list draws.
 * Folders come from the keys (AC-23.12): most exist only as a prefix, and one with a placeholder object is still one row.
 * The trash gives no folder rows, as in the folder list, so none can be renamed or moved from here.
 */
export function matchingItems(objects: readonly ObjectInfo[], root: string, query: string, showHidden: boolean): Item[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [];
  const trash = trashPrefixOf(root);
  const matches = (name: string) => name.toLowerCase().includes(needle);
  const folders = new Map<string, Item>();
  const files: Item[] = [];
  for (const object of objects) {
    const { key } = object;
    if (!key.startsWith(root)) continue;
    if (!key.startsWith(trash)) {
      for (const folder of foldersOf(key, root)) {
        // Judged folder by folder: a hidden file does not hide the folders above it.
        if (!folders.has(folder.key) && matches(folder.name) && searchable(folder.key, root, showHidden)) folders.set(folder.key, { kind: "folder", ...folder });
      }
    }
    if (key.endsWith("/") || !searchable(key, root, showHidden)) continue;
    const name = nameOf(key);
    if (matches(name)) files.push({ kind: "file", key, name, size: object.size, lastModified: object.lastModified ?? "", etag: object.etag, contentType: "", fileKind: fileKindOf(name) });
  }
  return [...folders.values(), ...files];
}
