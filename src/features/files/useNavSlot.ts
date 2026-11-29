import { useEffect, useSyncExternalStore } from "react";
import { RAIL_NEW_ID, SIDEBAR_NEW_ID, useLayout } from "@/components/layout";
import { useFilesChrome } from "./chrome";

const subscribe = () => () => undefined;

/**
 * Where a page that creates things draws New (AC-22.10): under the mark in the sidebar or the rail. Null on a phone,
 * where it is the floating button, and when no navigation is around (a screen rendered alone). A writable page claims
 * the slot, so the shell takes its switched-off button away.
 */
export function useNavSlot(writable: boolean): { slot: HTMLElement | null; place: "toolbar" | "nav" | "nav-collapsed" } {
  const layout = useLayout();
  const collapsed = useFilesChrome((state) => state.sidebarCollapsed);
  const id = layout === "sidebar" ? SIDEBAR_NEW_ID : layout === "rail" ? RAIL_NEW_ID : null;
  // Read again after the first commit: the navigation may be drawn in the same one as the page.
  const slot = useSyncExternalStore(subscribe, () => (id === null ? null : document.getElementById(id)));
  const claims = writable && slot !== null;
  useEffect(() => {
    if (!claims) return;
    useFilesChrome.setState({ newClaimed: true });
    return () => { useFilesChrome.setState({ newClaimed: false }); };
  }, [claims]);
  return { slot, place: slot === null ? "toolbar" : layout === "rail" || collapsed ? "nav-collapsed" : "nav" };
}
