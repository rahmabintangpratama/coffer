import { create } from "zustand";
import type { ConnectionSummary, JournalEntry } from "@/lib/types";

/** Whether an entry is for the bucket this connection reaches. Only then may it be shown or resumed (AC-45.7). */
export const belongsHere = (entry: Pick<JournalEntry, "endpoint" | "bucket">, connection: Pick<ConnectionSummary, "endpoint" | "bucket">): boolean =>
  entry.endpoint === connection.endpoint && entry.bucket === (connection.bucket ?? "");

interface OperationsState {
  /** Entries that were cut off (or ended with failures) and wait for Resume, Review or Discard. */
  interrupted: JournalEntry[];
  setInterrupted: (entries: JournalEntry[]) => void;
  upsertInterrupted: (entry: JournalEntry) => void;
  removeInterrupted: (id: string) => void;
}

export const useOperations = create<OperationsState>((set) => ({
  interrupted: [],
  setInterrupted: (interrupted) => { set({ interrupted }); },
  upsertInterrupted: (entry) => { set((state) => ({ interrupted: state.interrupted.some((existing) => existing.id === entry.id) ? state.interrupted.map((existing) => (existing.id === entry.id ? entry : existing)) : [...state.interrupted, entry] })); },
  removeInterrupted: (id) => { set((state) => ({ interrupted: state.interrupted.filter((entry) => entry.id !== id) })); },
}));

/** A lock drops the list; it is read again from the journal when the app opens again. */
export const clearInterruptedOperations = (): void => { useOperations.getState().setInterrupted([]); };
