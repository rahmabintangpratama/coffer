import { create } from "zustand";
import type { UploadRecord } from "@/lib/storage/db";
import type { ConnectionSummary } from "@/lib/types";

export type TransferStatus = "queued" | "waiting" | "running" | "done" | "failed";

export interface Transfer {
  id: string;
  name: string;
  /** The folder it goes into, for the row's second line. */
  folder: string;
  size: number;
  bytesDone: number;
  status: TransferStatus;
  /** An AppError code when it failed. */
  error?: string;
  /** Continues a stored upload (FR-42): removing its row does not discard it. */
  resumed?: true;
  /** The provider had lost the upload, so it started from the first part again (AC-42.5). */
  restarted?: true;
}

/** Why a paused upload could not be continued or discarded. */
export type PausedProblem = "mismatch" | "changed" | "busy" | "discardFailed";

/** An upload a reload cut off, waiting for its file to be chosen again (FR-42). */
export interface PausedUpload {
  id: string;
  name: string;
  /** The folder it goes into, "" at the top. */
  folder: string;
  partsDone: number;
  partsTotal: number;
  connection: ConnectionSummary;
  record: UploadRecord;
  problem?: PausedProblem;
  /** The file that was refused for its content, kept in memory for Start over (AC-42.14). */
  chosen?: File;
}

/** A move, rename or copy running in the background (FR-44: "Moving “{name}”" with progress). */
export interface OperationRow {
  id: string;
  name: string;
  /** The row's heading when it is not the move wording: "Moving to trash", "Restoring", "Deleting". */
  title?: string;
  done: number;
  total: number;
}

interface TransferState {
  operations: OperationRow[];
  setOperation: (row: OperationRow) => void;
  removeOperation: (id: string) => void;
  transfers: Transfer[];
  paused: PausedUpload[];
  collapsed: boolean;
  add: (transfers: Transfer[]) => void;
  patch: (id: string, patch: Partial<Transfer>) => void;
  remove: (id: string) => void;
  clearDone: () => void;
  /** Add paused rows, once each, and open the panel (AC-42.10). */
  addPaused: (rows: PausedUpload[]) => void;
  patchPaused: (id: string, problem: PausedProblem, chosen?: File) => void;
  removePaused: (id: string) => void;
  /** Forget the paused rows (a lock, another connection, or the removal of one). Their records stay. */
  clearPaused: (connectionId?: string) => void;
  setCollapsed: (collapsed: boolean) => void;
  reset: () => void;
}

export const useTransfers = create<TransferState>((set) => ({
  operations: [],
  setOperation: (row) => { set((state) => ({ operations: state.operations.some((existing) => existing.id === row.id) ? state.operations.map((existing) => (existing.id === row.id ? row : existing)) : [...state.operations, row], collapsed: false })); },
  removeOperation: (id) => { set((state) => ({ operations: state.operations.filter((row) => row.id !== id) })); },
  transfers: [],
  paused: [],
  collapsed: false,
  add: (transfers) => { set((state) => ({ transfers: [...state.transfers, ...transfers], collapsed: false })); },
  patch: (id, patch) => { set((state) => ({ transfers: state.transfers.map((transfer) => (transfer.id === id ? { ...transfer, ...patch } : transfer)) })); },
  remove: (id) => { set((state) => ({ transfers: state.transfers.filter((transfer) => transfer.id !== id) })); },
  clearDone: () => { set((state) => ({ transfers: state.transfers.filter((transfer) => transfer.status !== "done") })); },
  addPaused: (rows) => { set((state) => ({ paused: [...state.paused, ...rows.filter((row) => !state.paused.some((other) => other.id === row.id))], collapsed: false })); },
  patchPaused: (id, problem, chosen) => { set((state) => ({ paused: state.paused.map((row) => (row.id === id ? { ...row, problem, ...(chosen ? { chosen } : {}) } : row)) })); },
  removePaused: (id) => { set((state) => ({ paused: state.paused.filter((row) => row.id !== id) })); },
  clearPaused: (connectionId) => { set((state) => ({ paused: connectionId === undefined ? [] : state.paused.filter((row) => row.connection.id !== connectionId && row.record.connectionId !== connectionId) })); },
  setCollapsed: (collapsed) => { set({ collapsed }); },
  reset: () => { set({ transfers: [], paused: [], operations: [], collapsed: false }); },
}));
