import { sharedDb } from "./db";
import { heldOperationIds, heldUploadIds } from "./locks";

/**
 * On unlock (AC-45.6, SE-9): delete journal entries and upload records that a saved connection wrote after it was removed,
 * as a transfer in another tab can. A row goes only when it says it was written by a saved connection, that connection is
 * no longer stored, its lock is free, and no saved connection reaches the same endpoint and bucket (which could still
 * recover the move or abort the upload, D-41). Rows of a memory-only connection, and rows written before 0.1.2, never
 * say so and always stay. Without Web Locks nothing is deleted, as a live row cannot be told apart.
 */
export async function sweepOrphanRows(): Promise<{ journal: number; uploads: number }> {
  const [operations, uploads] = await Promise.all([heldOperationIds(), heldUploadIds()]);
  if (operations === null || uploads === null) return { journal: 0, uploads: 0 };
  const tx = (await sharedDb()).transaction(["connections", "journal", "uploads"], "readwrite");
  const saved = await tx.objectStore("connections").getAll();
  const ids = new Set(saved.map((profile) => profile.id));
  const places = new Set(saved.map((profile) => `${profile.endpoint}\n${profile.bucket ?? ""}`));
  const orphan = (row: { saved?: true; connectionId: string; endpoint: string; bucket: string }) =>
    row.saved === true && !ids.has(row.connectionId) && !places.has(`${row.endpoint}\n${row.bucket}`);
  const work: Promise<unknown>[] = [];
  let journal = 0;
  let records = 0;
  for (const entry of await tx.objectStore("journal").getAll()) {
    if (!orphan(entry) || operations.has(entry.id)) continue;
    journal += 1;
    work.push(tx.objectStore("journal").delete(entry.id));
  }
  for (const record of await tx.objectStore("uploads").getAll()) {
    if (!orphan(record) || uploads.has(record.id)) continue;
    records += 1;
    work.push(tx.objectStore("uploads").delete(record.id));
  }
  await Promise.all([...work, tx.done]);
  return { journal, uploads: records };
}
