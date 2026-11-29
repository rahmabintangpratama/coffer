/**
 * Whether the page is on its way out. Firefox fails the requests in flight as soon as a reload starts, while the page's code
 * still runs. An upload must not take that for a failure of its own, or it aborts what the next load could continue (FR-42).
 */

/** How long a page that announced it is leaving gets to go. It can also stay: a download announces the same. */
export const LEAVING_MS = 30_000;

let leftAt: number | null = null;

if (typeof window !== "undefined") {
  const leave = () => { leftAt = Date.now(); };
  window.addEventListener("beforeunload", leave);
  window.addEventListener("pagehide", leave);
  window.addEventListener("pageshow", () => { leftAt = null; });
}

/** Resolves at once on a page that stays. On a leaving page it resolves only if the page is still there afterwards. */
export function untilStaying(): Promise<void> {
  const wait = leftAt === null ? 0 : leftAt + LEAVING_MS - Date.now();
  return wait > 0 ? new Promise((resolve) => setTimeout(resolve, wait)) : Promise.resolve();
}
