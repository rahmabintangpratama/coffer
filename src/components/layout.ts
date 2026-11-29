import { createContext, useContext } from "react";

/** The shell the page is in, chosen by the width of .cf-root: compact below 768, rail to 1023, sidebar from 1024. */
export type LayoutMode = "compact" | "rail" | "sidebar";

export const LayoutContext = createContext<LayoutMode>("compact");

export const useLayout = (): LayoutMode => useContext(LayoutContext);

/** Where a page that creates things puts its New menu: under the mark in the sidebar (from 1024 px) or in the rail (AC-22.10). */
export const SIDEBAR_NEW_ID = "coffer-sidebar-new";
export const RAIL_NEW_ID = "coffer-rail-new";
