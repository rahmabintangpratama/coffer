import type { ConflictAnswer, ConflictQuestion } from "@/features/transfers";
import { keepBothKey } from "@/lib/s3/keys";

export interface ItemRef {
  /** The key, or for a folder its prefix ending in "/". */
  key: string;
  name: string;
  kind: "file" | "folder";
}

export interface Move {
  source: string;
  target: string;
  /** Never replace another object at the target (AC-45.9). */
  keep?: true;
  /** A folder the person chose to Merge: no Undo is offered (AC-32.7). */
  merged?: true;
}

/** The folder that holds a key or a folder prefix: "" or a prefix ending in "/". */
export function folderOf(key: string): string {
  const trimmed = key.endsWith("/") ? key.slice(0, -1) : key;
  return trimmed.slice(0, trimmed.lastIndexOf("/") + 1);
}

/** The one folder all the items are in, or null when they are in several (or there are none). */
export function commonFolder(items: readonly ItemRef[]): string | null {
  const folders = new Set(items.map((item) => folderOf(item.key)));
  const [only] = folders;
  return folders.size === 1 && only !== undefined ? only : null;
}

/** The key an item would have in a folder: `dest + name`, with the trailing slash of a folder. */
export const targetIn = (destination: string, item: ItemRef): string => `${destination}${item.name}${item.kind === "folder" ? "/" : ""}`;

/** `name (copy).ext` in the same folder, then `name (copy 2).ext` and on (AC-33.1, AC-33.3). */
export function copyCandidate(name: string, n: number): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  return `${stem} (${n === 1 ? "copy" : `copy ${n.toString()}`})${extension}`;
}

/** The new name with the extension kept out of the selection, so typing replaces the stem only (FR-32 edge case). */
export function stemLength(name: string): number {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? dot : name.length;
}

/**
 * Decide what happens to each item whose target already exists (AC-32.3, FR-43 semantics, D-42):
 * one question per clash until "apply to all". A file gets Replace, Keep both or Skip. A folder gets
 * Keep both (a free ` (n)` name) or Merge, answered as `replace`: objects with the same key are
 * overwritten as the move reaches them and objects only the destination holds are left alone. "Apply
 * to all" holds for files and for folders separately. `exists` is asked about a key or a folder prefix.
 * Two items never get one target: a later one keeps both without a question, as the earlier one's
 * source is gone by then (AC-32.6).
 */
export async function decideTargets(
  moves: readonly Move[],
  exists: (key: string) => Promise<boolean>,
  ask: (question: ConflictQuestion) => Promise<ConflictAnswer>,
): Promise<Move[]> {
  const clashing: boolean[] = [];
  for (const move of moves) clashing.push(await exists(move.target));
  const remaining = { file: 0, folder: 0 };
  const seen = new Set<string>();
  for (const [index, move] of moves.entries()) {
    if (clashing[index] && !seen.has(move.target)) remaining[move.target.endsWith("/") ? "folder" : "file"] += 1;
    seen.add(move.target);
  }
  const result: Move[] = [];
  const planned = new Set<string>();
  const take = (move: Move) => {
    planned.add(move.target);
    result.push(move);
  };
  /** The first ` (n)` name that neither the bucket nor an earlier item of this plan has. */
  const keepBoth = async (move: Move): Promise<void> => {
    const isFolder = move.target.endsWith("/");
    const base = isFolder ? move.target.slice(0, -1) : move.target;
    const tried = new Set<string>();
    for (;;) {
      const candidate = keepBothKey(base, (key) => tried.has(key));
      const target = isFolder ? `${candidate}/` : candidate;
      // Each candidate is asked about the bucket; the first free one wins.
      if (!planned.has(target) && !(await exists(target))) {
        take({ ...move, target });
        return;
      }
      tried.add(candidate);
    }
  };
  const sticky: Record<"file" | "folder", ConflictAnswer["choice"] | null> = { file: null, folder: null };
  for (const [index, move] of moves.entries()) {
    if (planned.has(move.target)) {
      await keepBoth(move);
      continue;
    }
    if (!clashing[index]) {
      take(move);
      continue;
    }
    const isFolder = move.target.endsWith("/");
    const kind = isFolder ? "folder" : "file";
    let choice: ConflictAnswer["choice"] | null = sticky[kind];
    if (choice === null) {
      const answer = await ask({ key: move.target, remaining: remaining[kind], ...(isFolder ? { folder: true } : {}) });
      choice = answer.choice;
      if (answer.applyToAll) sticky[kind] = choice;
    }
    remaining[kind] -= 1;
    if (choice === "skip") continue;
    if (choice === "replace") take(isFolder ? { ...move, merged: true } : move);
    else await keepBoth(move);
  }
  return result;
}
