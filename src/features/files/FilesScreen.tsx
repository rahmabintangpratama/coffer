import { useQueryClient } from "@tanstack/react-query";
import { Download, FolderInput, FolderPlus, Info, Share2, Star, StarOff, Trash2 } from "lucide-react";
import { createPortal } from "react-dom";
import { type DragEvent, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { Banner } from "@/components/Banner";
import { Button } from "@/components/Button";
import { ContextMenuArea, type MenuGroup } from "@/components/ActionMenu";
import { useLayout } from "@/components/layout";
import { Skeleton } from "@/components/Skeleton";
import { t } from "@/lib/i18n";
import type { AppError } from "@/lib/s3/errors";
import type { ConnectionSummary, FileItem, FolderItem, Settings } from "@/lib/types";
import { folderOf, useOperationDialogs, useTrashAction } from "@/features/operations";
import { ReadOnlyNotice, writeGate } from "@/features/readonly";
import { useRecordOpen, useStarActions, useStarredKeys } from "@/features/library";
import { useShareAction } from "@/features/share";
import { candidatesFromDrop, useTransfers, useUpload } from "@/features/transfers";
import { actionsFor, type ActionHandlers } from "./actions";
import { Breadcrumb } from "./Breadcrumb";
import { DetailsPanel } from "./DetailsPanel";
import { EmptyActions } from "./EmptyActions";
import { getClient } from "./client";
import { downloadItems } from "./download";
import { FileGrid } from "./FileGrid";
import { FileList } from "./FileList";
import { useKeptScroll } from "./keepScroll";
import { ListBanners } from "./ListBanners";
import { NewFolderDialog } from "./NewFolderDialog";
import { NewMenu } from "./NewMenu";
import { filterItems, hasFilters, type Item, noFilters, pathFromPrefix, prefixFromPath, sortItems, withoutHidden } from "./model";
import { ViewControls } from "./Toolbar";
import { closePreview, openPreview, readHashRoute, stepPreview, useHashRoute } from "./previewRoute";
import { useFilesChrome } from "./chrome";
import { ShortcutSheet } from "./ShortcutSheet";
import type { ItemShortcut } from "./shortcuts";

// The viewer is its own chunk, loaded the first time a file is opened.
const Preview = lazy(() => import("@/features/preview").then((module) => ({ default: module.Preview })));
import { useListing } from "./useListing";
import { useNavSlot } from "./useNavSlot";
import { toAppError } from "@/lib/s3/errors";
import { bucketChanged, cachedListing, dropFromListing, knownCount, listingIsStale, noteCount, scopeOf } from "@/lib/s3/inventory";
import { BucketSearchHeader } from "./BucketSearchHeader";
import { AUTO_SEARCH_BELOW } from "./config";
import { matchingItems } from "./searchAll";
import { useBucketScan } from "./useBucketScan";
import { usePullToRefresh } from "./usePullToRefresh";
import { useSelection } from "./selection";

/** Files: the folder named by the hash path, under the connection root. The folder is the key, so state resets on navigation. */
export interface FilesScreenProps {
  connection: ConnectionSummary;
  /** Settings and toasts live in the app shell; the feature gets what it needs as props. */
  settings: Pick<Settings, "view" | "sort" | "density" | "showHiddenFiles" | "confirmTrash">;
  onSettings: (patch: Partial<Settings>) => void;
  notify: (message: string, action?: { label: string; run: () => void; about?: readonly string[] }) => void;
  /** "Use another key" on the read-only banner: the app starts Add connection. */
  onUseAnotherKey: () => void;
}

export function FilesScreen(props: FilesScreenProps) {
  useHashRoute(); // the router sees the path only; the preview query is read here
  const root = props.connection.prefix ?? "";
  const relative = prefixFromPath(readHashRoute().path);
  return <Folder key={`${props.connection.id}|${relative}`} {...props} relative={relative} root={root} />;
}

function errorBody(error: AppError): string {
  if (error.code === "accessDenied") return t("files.error.denied");
  if (error.code === "network" || error.code === "cors") return t("files.error.body", { seconds: 30 });
  return t("files.error.generic");
}

function Folder({ connection, relative, root, settings, onSettings, notify, onUseAnotherKey }: FilesScreenProps & { relative: string; root: string }) {
  const layout = useLayout();
  const bucket = connection.bucket ?? "";
  const folderLabel = relative === "" ? bucket : (relative.slice(0, -1).split("/").at(-1) ?? bucket);
  const listing = useListing(connection, root + relative);
  const filters = useFilesChrome((state) => state.filters);
  const setFilters = useFilesChrome((state) => state.setFilters);
  const [detailsKey, setDetailsKey] = useState<string | null>(null);
  const [contextItem, setContextItem] = useState<Item | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ index: number; nonce: number } | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const queryClient = useQueryClient();
  const hasTransfers = useTransfers((state) => state.transfers.length + state.interrupted.length + state.operations.length > 0);
  const writable = connection.access === "readWrite";
  const selection = useSelection();
  const [, navigate] = useLocation();

  // The Files link reopens this folder later in the session (M11).
  const rememberFolder = useFilesChrome((state) => state.rememberFolder);
  useEffect(() => { rememberFolder(connection.id, pathFromPrefix(relative)); }, [rememberFolder, connection.id, relative]);

  // A new folder starts with nothing selected (AC-30.4).
  useEffect(() => {
    selection.clear();
    return () => { useSelection.getState().clear(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run on mount and unmount only
  }, []);

  const visible = useMemo(() => {
    const base = withoutHidden(listing.items, settings.showHiddenFiles);
    return sortItems(filterItems(base, filters), settings.sort);
  }, [listing.items, settings.showHiddenFiles, settings.sort, filters]);

  // Typing filters this folder and never lists the bucket; Enter or the button searches all of it (AC-23.7). With the
  // listing of a small bucket already in memory there is nothing to read: every key press filters it (AC-23.8).
  // Otherwise the search is for the text it was asked with: new text ends it, which cancels a scan under way.
  const query = filters.query.trim();
  const scope = scopeOf(connection);
  // "Back to this folder" holds until the pill is cleared or a search is asked for again.
  const [dismissed, setDismissed] = useState(false);
  if (dismissed && query === "") setDismissed(false);
  const listed = query === "" ? undefined : cachedListing(scope);
  const warm = !dismissed && listed !== undefined && !listed.capped && listed.objects.length < AUTO_SEARCH_BELOW;
  /** The text the bucket search is for. */
  const [asked, setAsked] = useState<string | null>(null);
  // Adjusted while rendering: no frame shows the folder between two key presses of a search answered from memory.
  if (asked !== query) {
    if (warm) setAsked(query);
    else if (asked !== null) setAsked(null);
  }
  const everywhere = asked === query && query !== "";
  // Bumped when Coffer changed something, so the results are read again.
  const [revision, setRevision] = useState(0);
  // How often a search was asked for with Enter or the button: only that reads an old listing again (AC-23.9).
  const [asks, setAsks] = useState(0);
  const scan = useBucketScan(connection, everywhere, revision.toString(), asks);
  // Asked again after a stopped or failed scan, it reads again.
  const stopped = scan.phase === "cancelled" || scan.phase === "error";
  const searchEverywhere = () => {
    if (query === "") return;
    setDismissed(false);
    if (asked !== query || stopped || listingIsStale(scope)) setAsks((current) => current + 1);
    setAsked(query);
  };
  const searchSubmits = useFilesChrome((state) => state.searchSubmits);
  const [submitsHandled, setSubmitsHandled] = useState(searchSubmits);
  if (submitsHandled !== searchSubmits) {
    setSubmitsHandled(searchSubmits);
    searchEverywhere();
  }
  // Focusing the field reads a bucket known to be small ahead, when its listing is not cached: never by itself after a
  // change, so a listing is read only when a search is about to happen (AC-23.15).
  const pillFocus = useFilesChrome((state) => state.pillFocus);
  const focusSeen = useRef(pillFocus);
  const [, setReadAhead] = useState(0);
  useEffect(() => {
    if (focusSeen.current === pillFocus) return;
    focusSeen.current = pillFocus;
    const count = knownCount(scope);
    if (count === undefined || count >= AUTO_SEARCH_BELOW || cachedListing(scope) !== undefined) return;
    void (async () => {
      const { prefetchListing, readAheadClientFor } = await import("@/lib/s3");
      // Drawn again, so results that can now be answered from memory show.
      if (await prefetchListing(readAheadClientFor(connection), connection, new AbortController().signal)) setReadAhead((read) => read + 1);
      // A convenience: code that does not load, or locked keys, leave the search to Enter.
    })().catch(() => undefined);
  }, [pillFocus, scope, connection]);
  // A bucket with no folders, listed to the end, has been counted.
  const flat = relative === "" && listing.mode === "complete" && listing.items.every((item) => item.kind === "file");
  const flatCount = listing.items.length;
  useEffect(() => { if (flat && knownCount(scope) === undefined) noteCount(scope, flatCount); }, [flat, flatCount, scope]);
  const results = useMemo(
    () => (everywhere ? sortItems(filterItems(matchingItems(scan.objects, root, query, settings.showHiddenFiles), filters), settings.sort) : []),
    [everywhere, scan.objects, root, query, settings.showHiddenFiles, settings.sort, filters],
  );
  // The items on screen: this folder's, or the search results. Selection, menus and the viewer work on these.
  const shown = everywhere ? results : visible;
  // Going between the folder and the results drops the selection, which named rows that are gone.
  useEffect(() => { useSelection.getState().clear(); }, [everywhere]);

  const selected = useMemo(() => shown.filter((item) => selection.keys.has(item.key)), [shown, selection.keys]);
  // The preview shows the files of this folder in the order of the list (FR-50); its key is in the address.
  const previewKey = readHashRoute().preview;
  const previewFiles = useMemo(() => shown.filter((item): item is FileItem => item.kind === "file"), [shown]);
  const previewIndex = previewKey === null ? -1 : previewFiles.findIndex((file) => file.key === previewKey);
  const closeViewer = useCallback(() => { closePreview(); }, []);
  // A file renamed, moved or trashed from the viewer leaves the list: the viewer shows the file that took its place,
  // or closes after the last one.
  const shownIndex = useRef(-1);
  useEffect(() => {
    if (previewKey === null) { shownIndex.current = -1; return; }
    if (previewIndex >= 0) { shownIndex.current = previewIndex; return; }
    if (shownIndex.current < 0 || (!everywhere && listing.isPending)) return;
    const next = previewFiles[Math.min(shownIndex.current, previewFiles.length - 1)];
    if (next) stepPreview(next.key);
    else closePreview();
  }, [previewKey, previewIndex, previewFiles, listing.isPending, everywhere]);
  // Once the viewer has closed, the row of the file it was showing takes focus, even if the list scrolled while moving
  // between files, and the selection follows it (AC-50.8). Not on a phone, where a selection turns taps into toggles, and
  // not over a selection of several, which was made on purpose.
  const viewerClosed = useCallback(
    (previewed: number) => {
      const key = previewFiles[previewed]?.key;
      const index = shown.findIndex((item) => item.key === key);
      if (key === undefined || index < 0) return;
      setFocusRequest((current) => ({ index, nonce: (current?.nonce ?? 0) + 1 }));
      const selected = useSelection.getState();
      if (layout !== "compact" && selected.keys.size <= 1) selected.set(key);
    },
    [previewFiles, shown, layout],
  );
  // After a toast's action (Undo puts the item back a moment later), the selected row takes focus once it is listed.
  // Adjusted while rendering, so it happens as soon as the row is in the list.
  const listFocusRequest = useFilesChrome((state) => state.listFocusRequest);
  const [listFocusHandled, setListFocusHandled] = useState(listFocusRequest);
  if (listFocusHandled !== listFocusRequest) {
    const index = shown.findIndex((item) => selection.keys.has(item.key));
    if (index >= 0 || selection.keys.size === 0) {
      setListFocusHandled(listFocusRequest);
      if (shown.length > 0) setFocusRequest((current) => ({ index: Math.max(index, 0), nonce: (current?.nonce ?? 0) + 1 }));
    }
  }
  const activate = useFilesChrome((state) => state.activate);
  const deactivate = useFilesChrome((state) => state.deactivate);
  const setSelection = useFilesChrome((state) => state.setSelection);
  // The app bar shows this folder's search and chips for as long as the screen is mounted.
  // The pill names the folder it filters; what Enter does is said under it while it has focus (AC-23.11).
  const searchPlaceholder = t("search.placeholderShort", { folder: folderLabel });
  const searchHint = everywhere ? "" : t("search.enterHint", { bucket });
  useEffect(() => { useFilesChrome.setState({ searchHint }); }, [searchHint]);
  useEffect(() => {
    activate(searchPlaceholder);
    return deactivate;
  }, [activate, deactivate, searchPlaceholder]);
  const searchAll = query !== "" && !everywhere ? (
    <Button variant="link" onClick={searchEverywhere}>{t("search.all", { bucket })}</Button>
  ) : null;
  const detailsFile = useMemo<FileItem | null>(() => {
    const found = (everywhere ? results : listing.items).find((item) => item.key === detailsKey);
    return found?.kind === "file" ? found : null;
  }, [everywhere, results, listing.items, detailsKey]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    // Refresh also reads the bucket again for a search.
    bucketChanged(bucket);
    setRevision((current) => current + 1);
    try {
      await listing.refresh();
    } finally {
      setRefreshing(false);
    }
  }, [listing, bucket]);
  usePullToRefresh(() => void refresh(), layout === "compact");
  useKeptScroll(root + relative, settings.view);

  // After uploads or a new folder the folder reloads from page 1.
  const reload = useCallback(() => {
    void queryClient.resetQueries({ queryKey: ["list", connection.id, bucket, root + relative] });
    // A search result's action changes another folder, whose kept listing is dropped.
    queryClient.removeQueries({ queryKey: ["list", connection.id], type: "inactive" });
    setRevision((current) => current + 1);
    // A rename, move or trash may have carried or removed a star (AC-80.2).
    void queryClient.invalidateQueries({ queryKey: ["starred", connection.id] });
    // A trash, restore or Undo changes what Trash lists (AC-70.5).
    void queryClient.invalidateQueries({ queryKey: ["trash", connection.id] });
  }, [queryClient, connection.id, bucket, root, relative, setRevision]);
  const runHooks = useMemo(() => ({ notify, onChanged: reload }), [notify, reload]);
  const { rename, copy: makeCopy, move, dialogs: operationDialogs } = useOperationDialogs({ connection, root, hooks: runHooks });
  const { trash, dialog: trashDialog } = useTrashAction({ connection, root, hooks: runHooks, confirm: settings.confirmTrash });
  const { share, dialog: shareDialog } = useShareAction({ connection, notify });
  const readOnly = !writable;
  const starredKeys = useStarredKeys(connection);
  const { star: addStars, unstar: removeStars } = useStarActions(connection, notify);
  const recordOpen = useRecordOpen(connection);
  // AC-81.1: every file shown in the viewer, also by Previous and Next, goes to Recent.
  const previewed = previewIndex >= 0 ? previewFiles[previewIndex] : undefined;
  useEffect(() => {
    if (previewed) recordOpen(previewed);
  }, [previewed, recordOpen]);
  // Nothing in the trash is trashed again (AC-36.5): neither inside it nor from a search that found it there.
  const canTrash = useCallback((item: { key: string }) => !item.key.startsWith(`${root}.coffer-trash/`), [root]);
  const inTrash = !canTrash({ key: root + relative });
  const openPath = useCallback(
    (key: string) => {
      // Opening a folder leaves the search, also when it is the folder already on screen.
      useFilesChrome.getState().setFilters(noFilters);
      navigate(pathFromPrefix(key.slice(root.length)));
    },
    [navigate, root.length],
  );

  // A search result may name an object that is gone since the listing was read (AC-23.14). It is asked for once, before
  // the action, and dropped with a notice when the bucket no longer has it. Any other failure is the action's to report.
  const present = useCallback(
    async (item: Item): Promise<boolean> => {
      if (!everywhere || item.kind !== "file") return true;
      try {
        const { headObject } = await import("@/lib/s3");
        await headObject(await getClient(connection), { bucket, key: item.key });
      } catch (error) {
        if (toAppError(error).code !== "noSuchKey") return true;
        dropFromListing(scope, item.key);
        setRevision((current) => current + 1);
        notify(t("search.everywhere.gone", { name: item.name }));
        return false;
      }
      return true;
    },
    [everywhere, connection, bucket, scope, notify, setRevision],
  );
  const whenPresent = useCallback(
    (item: Item, action: () => void) => {
      // A folder, and anything in the folder on screen, runs at once.
      if (!everywhere || item.kind !== "file") action();
      else void present(item).then((there) => { if (there) action(); });
    },
    [everywhere, present],
  );

  const handlers: ActionHandlers = useMemo(
    () => ({
      // A menu opened on a selected item acts on the whole selection (AC-37.3).
      download: (items) => {
        const state = useSelection.getState();
        const first = items[0];
        const chosen = first && items.length === 1 && state.keys.has(first.key) && state.keys.size > 1 ? shown.filter((item) => state.keys.has(item.key)) : items;
        if (!everywhere) void downloadItems(connection, chosen, notify);
        else void Promise.all(chosen.map(present)).then((there) => downloadItems(connection, chosen.filter((_, index) => there[index]), notify));
      },
      open: (item) => {
        if (item.kind === "folder") openPath(item.key);
        else whenPresent(item, () => { openPreview(item.key); });
      },
      preview: (item) => { if (item.kind === "file") whenPresent(item, () => { openPreview(item.key); }); },
      details: (item) => { if (item.kind === "file") setDetailsKey(item.key); },
      copyKey: (item) => {
        void navigator.clipboard.writeText(item.key).then(() => { notify(t("toast.copied")); });
      },
      share: (item) => { if (item.kind === "file") whenPresent(item, () => { share({ key: item.key, name: item.name }); }); },
      rename: (item) => { whenPresent(item, () => { rename({ key: item.key, name: item.name, kind: item.kind }); }); },
      makeCopy: (item) => { if (item.kind === "file") whenPresent(item, () => { makeCopy({ key: item.key, name: item.name, kind: "file" }); }); },
      // A menu opened on a selected item moves the whole selection, like Download.
      move: (items) => {
        const state = useSelection.getState();
        const first = items[0];
        const chosen = first && items.length === 1 && state.keys.has(first.key) && state.keys.size > 1 ? shown.filter((item) => state.keys.has(item.key)) : items;
        move(chosen.map((item) => ({ key: item.key, name: item.name, kind: item.kind })));
      },
      isStarred: (item) => starredKeys.has(item.key),
      star: (items, add) => {
        const state = useSelection.getState();
        const first = items[0];
        const chosen = first && items.length === 1 && state.keys.has(first.key) && state.keys.size > 1 ? shown.filter((item) => state.keys.has(item.key)) : items;
        (add ? addStars : removeStars)(chosen.map((item) => ({ key: item.key, kind: item.kind })));
      },
      ...(everywhere ? { openLocation: (item: Item) => { openPath(folderOf(item.key)); } } : {}),
      canTrash,
      ...(inTrash
        ? {}
        : {
            // A menu opened on a selected item trashes the whole selection, like Move.
            trash: (items: Item[]) => {
              const state = useSelection.getState();
              const first = items[0];
              const chosen = first && items.length === 1 && state.keys.has(first.key) && state.keys.size > 1 ? shown.filter((item) => state.keys.has(item.key)) : items;
              const movable = chosen.filter(canTrash);
              if (movable.length > 0) trash(movable.map((item) => ({ key: item.key, name: item.name, kind: item.kind })));
            },
          }),
    }),
    [connection, shown, notify, rename, makeCopy, move, trash, share, inTrash, canTrash, openPath, everywhere, starredKeys, addStars, removeStars, present, whenPresent],
  );

  // The selection bar is drawn by the app bar; it is told what is selected and which actions apply (AC-30.3).
  useEffect(() => {
    const onlyFiles = selected.every((item) => item.kind === "file");
    setSelection(selected.length, [
      { id: "download", label: t("act.download"), icon: <Download aria-hidden="true" className="size-5" />, disabled: !onlyFiles, onSelect: () => { handlers.download(selected); } },
      { id: "share", label: t("act.share"), icon: <Share2 aria-hidden="true" className="size-5" />, disabled: selected.length !== 1 || !onlyFiles, onSelect: () => { { const only = selected[0]; if (only) handlers.share(only); }; } },
      // Stars are local, so they stay on a read-only key; Remove when every selected item is starred, else Add.
      selected.length > 0 && selected.every((item) => starredKeys.has(item.key))
        ? { id: "unstar", label: t("act.unstar"), icon: <StarOff aria-hidden="true" className="size-5" />, onSelect: () => { handlers.star(selected, false); } }
        : { id: "star", label: t("act.star"), icon: <Star aria-hidden="true" className="size-5" />, onSelect: () => { handlers.star(selected, true); } },
      // A read-only key drops Move and Move to trash from the bar: it has no room for a reason line, and the menus say why (AC-111.3).
      ...(readOnly
        ? []
        : [
            { id: "move", label: t("act.move"), icon: <FolderInput aria-hidden="true" className="size-5" />, onSelect: () => { handlers.move(selected); } },
            ...(handlers.trash && selected.every(canTrash) ? [{ id: "trash", label: t("act.trash"), icon: <Trash2 aria-hidden="true" className="size-5" />, onSelect: () => { handlers.trash?.(selected); } }] : []),
          ]),
    ]);
  }, [selected, handlers, setSelection, readOnly, starredKeys, canTrash]);

  const openFolder = useCallback((folder: FolderItem) => { openPath(folder.key); }, [openPath]);
  // The pill is in the app bar, away from the list that owns the "/" shortcut, so it is found by its id.
  // While items are selected the selection bar replaces the app bar and the pill is not there: clear the selection,
  // and the app bar focuses the pill once it is back.
  const requestSearchFocus = useFilesChrome((state) => state.requestSearchFocus);
  const focusSearch = useCallback(() => {
    if (useSelection.getState().keys.size > 0) useSelection.getState().clear();
    requestSearchFocus();
  }, [requestSearchFocus]);
  const onContextItem = useCallback(
    (item: Item) => {
      if (actionsFor(item, handlers, readOnly).length === 0) return false;
      setContextItem(item);
      return true;
    },
    [handlers, readOnly],
  );

  const { upload, dialog: conflictDialog } = useUpload({ connection, folderPrefix: root + relative, folderName: folderLabel, notify, onUploaded: reload });
  const existingFolderNames = useMemo(() => new Set(listing.items.filter((item) => item.kind === "folder").map((item) => item.name)), [listing.items]);
  const createFolder = useCallback(
    async (name: string) => {
      const { clientFor, putFolder } = await import("@/lib/s3");
      await putFolder(clientFor(connection), { bucket, key: `${root}${relative}${name}/` });
      reload();
      // "Folder created · Open" (M11).
      notify(t("toast.folderCreated", { name }), { label: t("kb.open"), run: () => { navigate(pathFromPrefix(`${relative}${name}/`)); } });
    },
    [connection, bucket, root, relative, reload, notify, navigate],
  );

  // Dropping files anywhere in the screen uploads them here (AC-40.2). Only file drags react; the overlay hides on leave or drop.
  const isFileDrag = (event: DragEvent) => writable && event.dataTransfer.types.includes("Files");
  const depth = useRef(0);
  const dragHandlers = {
    onDragEnter: (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      depth.current += 1;
      setDragging(true);
    },
    onDragOver: (event: DragEvent) => {
      if (isFileDrag(event)) event.preventDefault();
    },
    onDragLeave: (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      depth.current = 0;
      setDragging(false);
      void candidatesFromDrop(event.dataTransfer).then(upload);
    },
  };

  // The current folder's menu (FolderMenu): New folder for now; Rename, Move and the rest are on the folder's own row in its parent.
  const folderMenu: MenuGroup[] = relative === "" ? [] : [
    {
      id: "new",
      actions: [{ id: "newFolder", label: t("act.newFolder"), icon: <FolderPlus aria-hidden="true" className="size-5 text-fg-muted" />, ...writeGate(readOnly).action(), onSelect: () => { setNewFolderOpen(true); } }],
    },
  ];

  const filtering = hasFilters(filters);
  const onSort = (by: "name" | "modified" | "size") => {
    onSettings({ sort: { by, dir: settings.sort.by === by && settings.sort.dir === "asc" ? "desc" : "asc" } });
  };

  // FR-26: a shortcut on an item acts on the selection when there is one, else on that item.
  const onShortcut = useCallback(
    (action: ItemShortcut, item: Item) => {
      const targets = selected.length > 0 ? selected : [item];
      const first = targets[0];
      if (!first) return;
      if (readOnly && (action === "rename" || action === "move" || action === "trash")) {
        notify(t("ro.reason"));
        return;
      }
      if (action === "rename") { if (targets.length === 1) handlers.rename(first); }
      else if (action === "move") handlers.move(targets);
      else if (action === "trash") handlers.trash?.(targets);
      else if (action === "star") handlers.star(targets, !targets.every((target) => starredKeys.has(target.key)));
      else if (first.kind === "file") handlers.details(first);
    },
    [selected, readOnly, notify, handlers, starredKeys],
  );
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // App-wide keys while Files shows: never while typing, and never under an open dialog (it owns Escape there).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target !== null && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if (typing || document.querySelector("dialog[open]") !== null) return;
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
      // "/" works wherever focus is, not only on a row: from the page it did nothing (QA).
      if (((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") || (plain && event.key === "/")) {
        event.preventDefault();
        focusSearch();
      } else if (event.key === "?" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setShortcutsOpen(true);
      } else if (event.key === "Escape" && useSelection.getState().keys.size > 0 && document.querySelector('[role="menu"]') === null) {
        // Escape clears the selection wherever focus is, a toast included (AC-30.4); an open menu closes first.
        useSelection.getState().clear();
      }
    };
    // Capture, so a browser or a widget that handles the key on the way down cannot swallow it first.
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("keydown", onKey, true); };
  }, [focusSearch]);

  const viewProps = { readOnly, onShortcut, items: shown, density: settings.density, folderLabel, handlers, onOpenFolder: openFolder, onContextItem, focusRequest };

  const nav = useNavSlot();
  const newMenu = <NewMenu onNewFolder={() => { setNewFolderOpen(true); }} onFiles={(candidates) => void upload(candidates)} raised={hasTransfers} place={nav.place} />;

  let body;
  if (listing.isPending) {
    body = (
      <div role="status" aria-label={t("files.loading")} className="flex flex-col gap-2" data-component="FileListLoading">
        {Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="h-12" />)}
      </div>
    );
  } else if (listing.error) {
    body = (
      <Banner tone="danger" title={t("files.error.title")} actions={<Button size="sm" onClick={listing.retry}>{t("act.retry")}</Button>}>
        {errorBody(listing.error)}
      </Banner>
    );
  } else if (listing.items.length === 0 && listing.mode === "complete") {
    body = (
      <div role="status" data-component="EmptyState" className="py-12 text-center">
        <h2 className="text-lg font-semibold">{relative === "" ? t("files.emptyBucket.title", { bucket }) : t("files.emptyFolder.title")}</h2>
        {/* From 768 px the body says files can be dropped here; a phone has no drag and drop. */}
        <p className="mt-2 text-fg-muted">{layout === "compact" ? t("files.emptyFolder.bodyPhone") : relative === "" ? t("files.emptyBucket.body") : t("files.emptyFolder.body")}</p>
        {writable && <EmptyActions onFiles={(candidates) => void upload(candidates)} onNewFolder={() => { setNewFolderOpen(true); }} />}
      </div>
    );
  } else if (visible.length === 0) {
    body = (
      <div role="status" data-component="EmptyState" className="py-12 text-center">
        <h2 className="text-lg font-semibold">{t("search.none.title", { q: filters.query })}</h2>
        <p className="mt-2 text-fg-muted">{relative === "" ? t("search.none.bodyRoot", { bucket }) : t("search.none.bodyFolder", { folder: folderLabel, bucket })}</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {searchAll && <Button variant="primary" onClick={searchEverywhere}>{t("search.all", { bucket })}</Button>}
          <Button onClick={() => { setFilters(noFilters); }}>{t("search.clearFilters")}</Button>
        </div>
      </div>
    );
  } else {
    const view = settings.view === "grid" ? <FileGrid {...viewProps} connection={connection} /> : <FileList {...viewProps} sort={settings.sort} onSort={onSort} />;
    body = (
      <ContextMenuArea component="ContextMenu" groups={contextItem ? actionsFor(contextItem, handlers, readOnly) : []}>
        {view}
      </ContextMenuArea>
    );
  }

  return (
    <section data-component="FilesScreen" className="relative flex gap-6" {...dragHandlers}>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <h1 className="sr-only">{t("nav.files")}</h1>
        {readOnly && <ReadOnlyNotice onUseAnotherKey={onUseAnotherKey} />}
        <div className="flex min-h-(--cf-size-touch-min) flex-wrap items-center justify-between gap-2">
          <Breadcrumb rootLabel={bucket} prefix={relative} menu={folderMenu} />
          <div className="flex items-center gap-2">
            <ViewControls sort={settings.sort} view={settings.view} onSort={(sort) => { onSettings({ sort }); }} onView={(view) => { onSettings({ view }); }} onRefresh={() => void refresh()} refreshing={refreshing} />
            {layout === "sidebar" && (
              <Button
                variant="ghost"
                iconOnly
                aria-label={t("act.details")}
                aria-pressed={detailsFile !== null}
                disabled={detailsFile === null && !(selected.length === 1 && selected[0]?.kind === "file")}
                title={t("act.details")}
                icon={<Info aria-hidden="true" className="size-5" />}
                onClick={() => {
                  const only = selected[0];
                  setDetailsKey(detailsFile !== null ? null : only?.kind === "file" ? only.key : null);
                }}
              />
            )}
            {writable && (nav.slot ? createPortal(newMenu, nav.slot) : newMenu)}
          </div>
        </div>
        {!everywhere && !listing.isPending && !listing.error && (
          <ListBanners
            mode={listing.mode}
            count={listing.items.length}
            sort={settings.sort}
            pageError={listing.pageError}
            filtering={filtering}
            onLoadAll={listing.loadAll}
            onCancel={listing.cancelLoadAll}
            onRetryPage={listing.retryPage}
          />
        )}
        {everywhere ? (
          <section data-component="BucketSearch" aria-labelledby="bucket-search-title" className="flex flex-col gap-3">
            <BucketSearchHeader bucket={bucket} query={query} scan={scan} matches={results.length} showHidden={settings.showHiddenFiles} onCancel={scan.cancel} onBack={() => { setAsked(null); setDismissed(true); }} onRefresh={() => void refresh()} />
            {results.length > 0 && (
              <ContextMenuArea component="ContextMenu" groups={contextItem ? actionsFor(contextItem, handlers, readOnly) : []}>
                <FileList
                  {...viewProps}
                  sort={settings.sort}
                  onSort={onSort}
                  label={t("search.everywhere.listLabel", { bucket })}
                  locationOf={(item) => {
                    const parent = folderOf(item.key).slice(root.length);
                    return { label: t("search.everywhere.inFolder", { folder: parent === "" ? bucket : `${bucket}/${parent.slice(0, -1)}` }), href: `#${pathFromPrefix(parent)}` };
                  }}
                />
              </ContextMenuArea>
            )}
          </section>
        ) : (
          <>
            {visible.length > 0 && searchAll && (
              <div className="flex justify-end">{searchAll}</div>
            )}
            {body}
          </>
        )}
      </div>
      <ShortcutSheet open={shortcutsOpen} onClose={() => { setShortcutsOpen(false); }} />
      {conflictDialog}
      {operationDialogs}
      {trashDialog}
      {shareDialog}
      {previewIndex >= 0 && (
        <Suspense fallback={null}>
          <Preview
            connection={connection}
            files={previewFiles}
            index={previewIndex}
            onClose={closeViewer}
            onClosed={viewerClosed}
            onStep={(delta) => {
              const next = previewFiles[previewIndex + delta];
              if (next) stepPreview(next.key);
            }}
            onDownload={(file) => { void downloadItems(connection, [file], notify); }}
            renderDetails={(file, close) => (
              <DetailsPanel inViewer layout={layout} connection={connection} file={file} folder={folderOf(file.key).slice(root.length) || "/"} onClose={close} onCopyKey={() => { handlers.copyKey(file); }} />
            )}
            onCopyKey={handlers.copyKey}
            onShare={(file) => { handlers.share(file); }}
            isStarred={(file) => starredKeys.has(file.key)}
            onToggleStar={(file) => { handlers.star([file], !starredKeys.has(file.key)); }}
            {...(readOnly || !handlers.trash || (previewed !== undefined && !canTrash(previewed))
              ? {}
              : { onRename: handlers.rename, onMove: (file: FileItem) => { handlers.move([file]); }, onTrash: (file: FileItem) => { handlers.trash?.([file]); } })}
          />
        </Suspense>
      )}
      <NewFolderDialog open={newFolderOpen} onClose={() => { setNewFolderOpen(false); }} parentPrefix={root + relative} existingNames={existingFolderNames} onCreate={createFolder} />
      {dragging && (
        <div role="status" data-component="DropOverlay" className="pointer-events-none fixed inset-0 z-(--cf-z-overlay) flex items-center justify-center bg-overlay p-6">
          <div className="rounded-lg border-2 border-dashed border-accent bg-elevated p-8 text-center shadow-overlay">
            <p className="text-lg font-semibold">{t("drop.title", { folder: folderLabel })}</p>
            <p className="mt-1 text-fg-muted">{t("drop.sub")}</p>
          </div>
        </div>
      )}
      <DetailsPanel
        layout={layout}
        connection={connection}
        file={detailsFile}
        folder={(detailsFile ? folderOf(detailsFile.key).slice(root.length) : relative) || "/"}
        onClose={() => {
          const closing = detailsFile;
          setDetailsKey(null);
          // From 1024 px the panel is part of the page, not a dialog, so nothing hands focus back; in the sheet the menu that opened it
          // is already gone when the dialog closes, so the browser has nowhere to return to. Either way focus would drop to the page.
          if (closing) {
            const label = t("row.more", { name: closing.name });
            requestAnimationFrame(() => {
              [...document.querySelectorAll<HTMLElement>("button[aria-haspopup='menu']")].find((button) => button.getAttribute("aria-label") === label)?.focus();
            });
          }
        }}
        onCopyKey={() => { if (detailsFile) handlers.copyKey(detailsFile); }}
      />
    </section>
  );
}
