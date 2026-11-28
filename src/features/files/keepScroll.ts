import { useEffect, useLayoutEffect, useRef } from "react";

/** The page's scroll position per folder, for this session only. */
const positions = new Map<string, number>();
/** Frames to keep putting the position back while the new view grows to its full height. */
const RESTORE_FRAMES = 30;

/**
 * Keeps the page where it was when the list is redrawn as a grid or back. The new view starts short and grows once
 * its virtualizer has measured, so the browser clamps the scroll position on the way; the folder's last position is
 * put back on each frame until the page holds it, and the clamped positions are not remembered meanwhile.
 */
export function useKeptScroll(folder: string, view: string): void {
  const restoring = useRef(false);

  useEffect(() => {
    const save = () => { if (!restoring.current) positions.set(folder, window.scrollY); };
    window.addEventListener("scroll", save, { passive: true });
    return () => { window.removeEventListener("scroll", save); };
  }, [folder]);

  const shown = useRef(view);
  useLayoutEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    const top = positions.get(folder);
    if (top === undefined) return;
    restoring.current = true;
    let frames = 0;
    let frame = 0;
    const put = () => {
      window.scrollTo(0, top);
      frames += 1;
      if (Math.abs(window.scrollY - top) <= 1 && frames > 2) {
        restoring.current = false;
        return;
      }
      if (frames >= RESTORE_FRAMES) {
        restoring.current = false;
        return;
      }
      frame = requestAnimationFrame(put);
    };
    put();
    return () => {
      cancelAnimationFrame(frame);
      restoring.current = false;
    };
  }, [folder, view]);
}
