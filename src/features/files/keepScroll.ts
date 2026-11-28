import { useEffect, useLayoutEffect, useRef } from "react";

/** The page's scroll position per folder, for this session only. */
const positions = new Map<string, number>();

/**
 * Keeps the page where it was when the list is redrawn as a grid or back. The new view starts short, so the browser
 * clamps the scroll position before it grows; the last position is put back once the new view is in the page.
 */
export function useKeptScroll(folder: string, view: string): void {
  useEffect(() => {
    const save = () => { positions.set(folder, window.scrollY); };
    window.addEventListener("scroll", save, { passive: true });
    return () => { window.removeEventListener("scroll", save); };
  }, [folder]);

  const shown = useRef(view);
  useLayoutEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    const top = positions.get(folder);
    if (top === undefined) return;
    window.scrollTo(0, top);
    // The virtualizer measures its offset after this; once more on the next frame.
    const frame = requestAnimationFrame(() => { window.scrollTo(0, top); });
    return () => { cancelAnimationFrame(frame); };
  }, [folder, view]);
}
