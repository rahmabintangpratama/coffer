import { create } from "zustand";
import type { SelectionAction } from "@/components/SelectionBar";
import { type Filters, noFilters } from "./model";

/**
 * What the Files screen puts into the app bar (design: the search pill and filter
 * chips live there, and the selection bar replaces it while items are selected).
 * The screen writes, the app bar reads. It holds names and callbacks, never bucket
 * contents. Small and free of heavy imports: the app bar is in the first bundle.
 */
interface FilesChromeState {
  /** The Files route is showing and the app bar should carry its controls. */
  active: boolean;
  /** The search pill's placeholder: it names exactly what the pill searches (the folder, or the top of the bucket). */
  searchPlaceholder: string;
  /** What Enter does from the pill, or "" once the whole bucket is being searched. */
  searchHint: string;
  filters: Filters;
  selectedCount: number;
  selectionActions: SelectionAction[];
  /** The shell's sidebar is collapsed to icons: New, which a page puts at its top, shows only its icon. */
  sidebarCollapsed: boolean;
  /** The last folder opened per connection, as its Files path, for the Files link (this session only, cleared on lock). */
  lastFolder: Readonly<Record<string, string>>;
  rememberFolder: (connectionId: string, path: string) => void;
  /** Bumped to ask the app bar to focus its search pill once the pill is on screen (it is not while items are selected). */
  searchFocusRequest: number;
  requestSearchFocus: () => void;
  /** The last request the pill has taken. Kept here, not in the app bar: the bar may mount after the request. */
  searchFocusHandled: number;
  searchFocused: () => void;
  /**
   * Bumped to ask the list to take focus back on its selected row (or the first) once that row is there: after a
   * toast's action, focus would otherwise be on the page and the list's keys (Delete, F2) would do nothing.
   */
  listFocusRequest: number;
  requestListFocus: () => void;
  /** Bumped when the pill takes focus: Files may read a small bucket ahead (AC-23.15). */
  pillFocus: number;
  pillFocused: () => void;
  /** Bumped by Enter in the pill: Files searches all of the bucket (AC-23.7). */
  searchSubmits: number;
  submitSearch: () => void;
  activate: (searchPlaceholder: string) => void;
  deactivate: () => void;
  setFilters: (filters: Filters) => void;
  setSelection: (count: number, actions: SelectionAction[]) => void;
}

export const useFilesChrome = create<FilesChromeState>((set) => ({
  active: false,
  searchPlaceholder: "",
  searchHint: "",
  filters: noFilters,
  selectedCount: 0,
  selectionActions: [],
  sidebarCollapsed: false,
  lastFolder: {},
  searchFocusRequest: 0,
  requestSearchFocus: () => { set((state) => ({ searchFocusRequest: state.searchFocusRequest + 1 })); },
  searchFocusHandled: 0,
  searchFocused: () => { set((state) => ({ searchFocusHandled: state.searchFocusRequest })); },
  listFocusRequest: 0,
  requestListFocus: () => { set((state) => ({ listFocusRequest: state.listFocusRequest + 1 })); },
  pillFocus: 0,
  pillFocused: () => { set((state) => ({ pillFocus: state.pillFocus + 1 })); },
  searchSubmits: 0,
  submitSearch: () => { set((state) => ({ searchSubmits: state.searchSubmits + 1 })); },
  rememberFolder: (connectionId, path) => { set((state) => ({ lastFolder: { ...state.lastFolder, [connectionId]: path } })); },
  activate: (searchPlaceholder) => { set({ active: true, searchPlaceholder }); },
  // Leaving a folder drops its search and filters, as the screen's state always did.
  // A request the pill never took does not follow to the next folder or screen.
  deactivate: () => { set((state) => ({ active: false, filters: noFilters, selectedCount: 0, selectionActions: [], searchHint: "", searchFocusHandled: state.searchFocusRequest })); },
  setFilters: (filters) => { set({ filters }); },
  setSelection: (selectedCount, selectionActions) => { set({ selectedCount, selectionActions }); },
}));

