import { lazy, Suspense, useEffect, useState } from "react";
import { CopyBoundary } from "@/components/CopyBoundary";
import { ScreenLoading } from "@/components/ScreenLoading";
import { LoadError } from "./LoadError";
import { useLeftover } from "./leftover";
import { routes } from "./routes";
import { useSession } from "./session";
import { TabSyncLost } from "./TabSyncLost";

// Onboarding, the provider presets and the form are not needed once connected, so they are one lazy chunk.
const OnboardingFlow = lazy(() => import("@/features/onboarding").then((module) => ({ default: module.OnboardingFlow })));
const onboardingGroups = ["ob"] as const;
// Unlock is its own small chunk: a device with saved connections opens on it, so it must not wait for the shell.
const UnlockScreen = lazy(() => import("@/features/onboarding/UnlockScreen").then((module) => ({ default: module.UnlockScreen })));
const LockedMemoryScreen = lazy(() => import("@/features/onboarding/LockedMemoryScreen").then((module) => ({ default: module.LockedMemoryScreen })));
const unlockGroups = ["ob", "forget"] as const;
const EditConnectionScreen = lazy(() => import("./EditConnectionScreen"));
const editGroups = ["ob", "form", "conn"] as const;
// The connected app (shell, routes, query client, transfers) loads after the connection exists, not before the first paint.
const ConnectedApp = lazy(() => import("./ConnectedApp"));

const blank = <ScreenLoading page />;

/** The module that hears Lock and Forget from the other tabs. Tried twice: one request can fail in passing. */
const loadTabSync = () => import("@/lib/storage/tabsync").catch(() => import("@/lib/storage/tabsync"));

/**
 * Unlock when keys are locked, onboarding until a connection exists (or while one is added), then the connected app.
 * Paths come from routes.ts. The lock, tab-sync and forget code loads when it is first needed.
 */
export function App() {
  const connection = useSession((state) => state.connection);
  const locked = useSession((state) => state.locked);
  const adding = useSession((state) => state.adding);
  const resuming = useSession((state) => state.resuming);
  const editing = useSession((state) => state.editing);
  const uploadsLeft = useLeftover((state) => state.shown);

  const [deaf, setDeaf] = useState(false);

  // Lock and Forget in another tab reach this one (FR-9, FR-10).
  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void loadTabSync().then(({ tabSync }) => {
      if (cancelled) return;
      stop = tabSync().subscribe((message) => {
        void import("./lock").then(
          (module) => { module.applyTabMessage(message); },
          // The lock code could not load (offline, or a new deploy removed the old chunk): the keys still go.
          () => {
            if (message.type === "activity") return;
            void import("@/lib/storage/vault").then(({ vault }) => { vault.lock(); });
            useSession.getState().lock({ reason: "remote" });
          },
        );
      });
    }, () => {
      // A tab that cannot hear the others must not stay unlocked (AC-9.10). Without the vault's code there are no keys.
      void import("@/lib/storage/vault").then(({ vault }) => { vault.close(); }, () => undefined);
      setDeaf(true);
    });
    return () => { cancelled = true; stop?.(); };
  }, []);

  // In place of every screen, so that nothing here can unlock or connect again before the reload.
  if (deaf) return <TabSyncLost />;

  if (adding || (!connection && !locked)) {
    const session = useSession.getState();
    return (
      <CopyBoundary groups={onboardingGroups} fallback={blank} errorFallback={<LoadError />}>
        <Suspense fallback={blank}>
          <OnboardingFlow
            adding={adding}
            uploadsLeft={uploadsLeft}
            {...(resuming ? { resume: { providerId: resuming.providerId, values: resuming.fields, bucket: resuming.bucket ?? "" } } : {})}
            onCancel={session.stopAdding}
            onConnected={(summary) => {
              useLeftover.getState().dismiss();
              session.connect(summary);
              void import("@/lib/storage/vault").then(({ vault }) => vault.saved()).then(session.setSaved, () => undefined);
              // The app lands on Files; a hash route, so nothing about the connection goes in the URL path.
              window.location.hash = `#${routes.files}`;
            }}
          />
        </Suspense>
      </CopyBoundary>
    );
  }

  if (locked?.memoryOnly) {
    const session = useSession.getState();
    const memory = locked.memoryOnly;
    return (
      <CopyBoundary groups={unlockGroups} fallback={blank} errorFallback={<LoadError />}>
        <Suspense fallback={blank}>
          <LockedMemoryScreen
            connection={memory}
            reason={locked.reason}
            onReenter={() => { session.startReenter(memory); }}
            onUnlockSaved={() => { session.lock({ reason: "start" }); }}
          />
        </Suspense>
      </CopyBoundary>
    );
  }

  if (locked) {
    const session = useSession.getState();
    return (
      <CopyBoundary groups={unlockGroups} fallback={blank} errorFallback={<LoadError />}>
        <Suspense fallback={blank}>
          <UnlockScreen
            reason={locked.reason}
            uploadsLeft={uploadsLeft}
            {...(locked.minutes === undefined ? {} : { minutes: locked.minutes })}
            {...(locked.connectionId !== undefined ? { previousId: locked.connectionId } : connection ? { previousId: connection.id } : {})}
            onUnlocked={(open, saved) => {
              useLeftover.getState().dismiss();
              session.unlocked(open, saved);
              void import("./after-unlock").then((module) => module.afterUnlock());
              if (window.location.hash === "" || window.location.hash === "#") window.location.hash = `#${routes.files}`;
            }}
            onUseOther={session.startAdding}
            onNothingSaved={() => { session.leaveLock(); }}
            onStopTransfers={() => { void import("./lock").then((module) => { module.stopTransfersAndLock(); }); }}
            onForget={() => import("./lock").then((module) => module.forgetThisDevice())}
          />
        </Suspense>
      </CopyBoundary>
    );
  }

  if (editing) {
    return (
      <CopyBoundary groups={editGroups} fallback={blank} errorFallback={<LoadError />}>
        <Suspense fallback={blank}>
          <EditConnectionScreen connection={editing} />
        </Suspense>
      </CopyBoundary>
    );
  }

  return (
    <Suspense fallback={blank}>
      {connection && <ConnectedApp connection={connection} />}
    </Suspense>
  );
}
