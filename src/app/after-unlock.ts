/**
 * Housekeeping once the saved connections are open (AC-45.6): rows that a removed connection left behind are deleted.
 * It is loaded on first use so that Unlock's first screen does not carry it, and a failure never reaches the person.
 */
export async function afterUnlock(): Promise<void> {
  try {
    const { sweepOrphanRows } = await import("@/lib/storage/sweep");
    await sweepOrphanRows();
  } catch {
    // Storage can be missing (some private modes); the rows are only clutter and are tried again on the next unlock.
  }
}
