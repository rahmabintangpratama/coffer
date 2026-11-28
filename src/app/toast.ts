import { create } from "zustand";

export interface ToastItem {
  id: number;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  /** The keys the action depends on (an Undo's): a later operation on them withdraws the toast. */
  about?: readonly string[];
}

interface ToastState {
  toasts: ToastItem[];
  push: (toast: Omit<ToastItem, "id">) => number;
  dismiss: (id: number) => void;
  /** Withdraw the toasts whose action depends on any of these keys, or on a key inside one of these folders. */
  supersede: (keys: readonly string[]) => void;
}

const overlaps = (a: string, b: string) => a === b || (a.endsWith("/") && b.startsWith(a)) || (b.endsWith("/") && a.startsWith(b));

let nextId = 1;

export const useToasts = create<ToastState>((set) => ({
  toasts: [],
  push: (toast) => {
    const id = nextId++;
    set((state) => ({ toasts: [...state.toasts, { ...toast, id }] }));
    return id;
  },
  dismiss: (id) => {
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
  },
  supersede: (keys) => {
    set((state) => ({ toasts: state.toasts.filter((toast) => !toast.about?.some((key) => keys.some((other) => overlaps(key, other)))) }));
  },
}));

/** A notice with an optional action, as features hand them to the app. */
export function notifyToast(message: string, action?: { label: string; run: () => void; about?: readonly string[] }): void {
  useToasts.getState().push({ message, ...(action ? { actionLabel: action.label, onAction: action.run, ...(action.about ? { about: action.about } : {}) } : {}) });
}
