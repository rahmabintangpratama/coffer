import { create } from "zustand";

/**
 * Whether Coffer removed records of uploads that it could not abort (AC-11.8, SE-12), for the Welcome or Unlock screen to
 * say once. Forget this device reloads the page and stores nothing, so it says so through the address, which is cleared
 * as soon as it is read.
 */
export const LEFTOVER_HASH = "#uploads-left";

function readMark(): boolean {
  if (typeof window === "undefined" || window.location.hash !== LEFTOVER_HASH) return false;
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  return true;
}

export const useLeftover = create<{ shown: boolean; report: () => void; dismiss: () => void }>((set) => ({
  shown: readMark(),
  report: () => { set({ shown: true }); },
  dismiss: () => { set({ shown: false }); },
}));
