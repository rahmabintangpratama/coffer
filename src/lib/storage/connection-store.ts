import type { ConnectionProfile } from "@/lib/types";
import { sharedDb } from "./db";

/** The saved records changed between reading them and writing them back. */
export class RecordsChangedError extends Error {
  constructor() {
    super("saved connections changed");
    this.name = "RecordsChangedError";
  }
}

/** Which records there are and what is sealed in each, whatever order they come in. */
const sealedState = (profiles: readonly ConnectionProfile[]): string => JSON.stringify(profiles.map((profile) => [profile.id, JSON.stringify(profile.credentials)]).sort());

/**
 * Saved connections in the `connections` store. A profile here always has `credentials.storage === "encrypted"`:
 * a memory-only profile is never persisted (lib/storage AGENTS.md). The vault writes and reads these; nothing
 * else needs them in full.
 */
export const connectionStore = {
  async put(profile: ConnectionProfile): Promise<void> {
    if (profile.credentials.storage !== "encrypted") throw new Error("only encrypted connections are stored");
    await (await sharedDb()).put("connections", profile);
  },
  /**
   * Replace sealed records in one transaction: all of them or none, so re-encryption never leaves two salts behind. It
   * writes only while the stored records are still the ones that were read (`expected`); a write or a removal in
   * between aborts it.
   */
  async swap(expected: readonly ConnectionProfile[], next: readonly ConnectionProfile[]): Promise<void> {
    if (next.some((profile) => profile.credentials.storage !== "encrypted")) throw new Error("only encrypted connections are stored");
    const transaction = (await sharedDb()).transaction("connections", "readwrite");
    // Settled either way below; without a handler an abort would also be reported as unhandled.
    transaction.done.catch(() => undefined);
    try {
      if (sealedState(await transaction.store.getAll()) !== sealedState(expected)) throw new RecordsChangedError();
      for (const profile of next) await transaction.store.put(profile);
    } catch (error) {
      // A put that throws leaves the earlier ones queued: without the abort they would be committed.
      try {
        transaction.abort();
      } catch {
        // Already finished or aborted.
      }
      throw error;
    }
    await transaction.done;
  },
  async get(id: string): Promise<ConnectionProfile | undefined> {
    return (await sharedDb()).get("connections", id);
  },
  async list(): Promise<ConnectionProfile[]> {
    return (await sharedDb()).getAll("connections");
  },
  async count(): Promise<number> {
    return (await sharedDb()).count("connections");
  },
  async delete(id: string): Promise<void> {
    await (await sharedDb()).delete("connections", id);
  },
};
