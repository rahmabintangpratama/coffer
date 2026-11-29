import { QueryClientProvider } from "@tanstack/react-query";
import { lazy, Suspense, useEffect } from "react";
import { Route, Router, Switch } from "wouter";
import { InterruptedBanner, loadInterrupted } from "@/features/operations";
import { configureTransfers } from "@/features/transfers";
import { scopeOf } from "@/lib/s3/inventory";
import type { ConnectionSummary } from "@/lib/types";
import { loadPausedUploads } from "./paused-uploads";
import { notifyToast, useToasts } from "./toast";
import { CopyBoundary } from "@/components/CopyBoundary";
import { ScreenLoading } from "@/components/ScreenLoading";
import { LoadError } from "./LoadError";
import { queryClient } from "./query";
import { routes } from "./routes";
import { NotFoundScreen } from "./screens/NotFoundScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { useSettings } from "./settings";
import { Shell } from "./Shell";
import { useAutoLock } from "./useAutoLock";
import { useAppLocation } from "./hash-location";

// Browsing is its own chunk too: the listing code, the virtualizer and the menus load when Files opens.
const FilesRoute = lazy(() => import("./screens/FilesRoute"));
const TrashRoute = lazy(() => import("./screens/TrashRoute"));
const StarredRoute = lazy(() => import("./screens/StarredRoute"));
const RecentRoute = lazy(() => import("./screens/RecentRoute"));
const StorageScreen = lazy(() => import("@/features/storage").then((module) => ({ default: module.StorageScreen })));
const HomeScreen = lazy(() => import("@/features/files").then((module) => ({ default: module.HomeScreen })));
const filesGroups = ["files", "det", "filter", "search", "sel", "kind", "col", "view", "sort", "row", "menu", "home", "type", "dlg", "conf", "upl", "drop", "pv", "op", "ro", "share", "kb", "star"] as const;
const starredGroups = ["star"] as const;
const recentGroups = ["home"] as const;
const storageGroups = ["stor"] as const;
const trashGroups = ["trash", "del", "sel", "conf", "op", "ro"] as const;
const settingsGroups = ["sec", "stored", "forget", "reveal", "conn", "ob", "beh", "about", "op"] as const;

/** Long enough for the screen the person lands on to ask for its own listing first. */
const PREFETCH_DELAY_MS = 800;

// The upload queue reads how many parts may be in flight from the settings at the moment each part starts.
// A continued upload has no screen waiting for it: its connection's listings are read again.
configureTransfers({
  getConcurrency: () => useSettings.getState().uploadConcurrency,
  onContinued: (connection) => { void queryClient.resetQueries({ queryKey: ["list", connection.id] }); },
});

/** The interrupted-operation banner, with its copy loaded first; it draws nothing while nothing was interrupted. */
function OperationsBanner(props: { connection: ConnectionSummary; notify: (message: string, action?: { label: string; run: () => void; about?: readonly string[] }) => void }) {
  return (
    <CopyBoundary groups={["op", "dlg", "files"]} fallback={null} errorFallback={null}>
      <InterruptedBanner {...props} />
    </CopyBoundary>
  );
}

/**
 * Everything after a connection exists: the query client, the router, the shell and
 * its routes. It is one lazy chunk, so the first paint (Welcome and the connection
 * form) does not carry TanStack Query, the shell, the transfer queue or the settings.
 */
export default function ConnectedApp({ connection }: { connection: ConnectionSummary }) {
  // Uploads that a reload cut off are offered to be continued, or aborted, as soon as a connection to their bucket exists
  // (FR-42): after an unlock, or when the same endpoint and bucket are connected again.
  useEffect(() => {
    const gone = new AbortController();
    // IndexedDB can be missing (some private modes); this is best effort and must never break the app.
    void loadPausedUploads(connection, { signal: gone.signal }).catch(() => undefined);
    // Moves that were running when the page closed become "interrupted" and wait for Resume, Review or Discard (FR-45).
    void loadInterrupted(connection).catch(() => undefined);
    return () => { gone.abort(); };
  }, [connection]);
  const push = useToasts((state) => state.push);
  // Opening a connection starts its prefetch budget. A bucket already known to be small this session is read ahead once
  // the first screen has had its turn; one not counted yet waits for the search field (AC-23.15).
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    void import("@/lib/s3").then(({ connectionOpened, prefetchListing, readAheadClientFor }) => {
      if (abort.signal.aborted) return;
      connectionOpened(scopeOf(connection));
      timer = setTimeout(() => void prefetchListing(readAheadClientFor(connection), connection, abort.signal), PREFETCH_DELAY_MS);
    }).catch(() => undefined);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [connection]);
  // Auto-lock watches for input while the saved connections are open (FR-9).
  useAutoLock();

  const screenFallback = <ScreenLoading />;
  return (
    <QueryClientProvider client={queryClient}>
      <Router hook={useAppLocation}>
        <Shell>
          <OperationsBanner connection={connection} notify={notifyToast} />
          <Switch>
            <Route path={routes.home}>
              <CopyBoundary groups={filesGroups} fallback={screenFallback} errorFallback={<LoadError />}>
                <Suspense fallback={screenFallback}>
                  <HomeScreen connection={connection} notify={notifyToast} />
                </Suspense>
              </CopyBoundary>
            </Route>
            <Route path={`${routes.files}/*?`}>
              <CopyBoundary groups={filesGroups} fallback={screenFallback} errorFallback={<LoadError />}>
                <Suspense fallback={screenFallback}>
                  <FilesRoute connection={connection} />
                </Suspense>
              </CopyBoundary>
            </Route>
            <Route path={routes.starred}>
              <CopyBoundary groups={starredGroups} fallback={screenFallback} errorFallback={<LoadError />}>
                <Suspense fallback={screenFallback}>
                  <StarredRoute connection={connection} />
                </Suspense>
              </CopyBoundary>
            </Route>
            <Route path={routes.recent}>
              <CopyBoundary groups={recentGroups} fallback={screenFallback} errorFallback={<LoadError />}>
                <Suspense fallback={screenFallback}>
                  <RecentRoute connection={connection} />
                </Suspense>
              </CopyBoundary>
            </Route>
            <Route path={routes.trash}>
              <CopyBoundary groups={trashGroups} fallback={screenFallback} errorFallback={<LoadError />}>
                <Suspense fallback={screenFallback}>
                  <TrashRoute connection={connection} />
                </Suspense>
              </CopyBoundary>
            </Route>
            <Route path={routes.storage}>
              <CopyBoundary groups={storageGroups} fallback={screenFallback} errorFallback={<LoadError />}>
                <Suspense fallback={screenFallback}>
                  <StorageScreen connection={connection} />
                </Suspense>
              </CopyBoundary>
            </Route>
            <Route path={`${routes.settings}/*?`}>
              <CopyBoundary groups={settingsGroups} fallback={screenFallback} errorFallback={<LoadError />}>
                <SettingsScreen connection={connection} notify={(message) => { push({ message }); }} />
              </CopyBoundary>
            </Route>
            <Route>
              <NotFoundScreen />
            </Route>
          </Switch>
        </Shell>
      </Router>
    </QueryClientProvider>
  );
}
