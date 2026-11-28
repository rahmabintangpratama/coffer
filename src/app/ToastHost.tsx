import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "wouter";
import { Toast } from "@/components/Toast";
import { useLayout } from "@/components/layout";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useFilesChrome } from "@/features/files/chrome";
import { onOperationStart } from "@/features/operations";
import { useToasts } from "./toast";

/** The open full-screen viewer, if any. A modal dialog puts the page under it, toasts included, so they go inside it. */
const topModal = () => document.querySelector<HTMLElement>('dialog[data-component="Preview"][open]');
const subscribeModals = (listener: () => void) => {
  const observer = new MutationObserver(listener);
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
  return () => { observer.disconnect(); };
};

/**
 * Where toasts appear: above the bottom nav below 768 px, bottom left of the content from 768 px,
 * clear of the rail or sidebar (the connection switcher sits at its bottom). A toast with no action
 * goes when the screen changes; one whose action still applies (Undo) stays until its time ends.
 * Choosing the action closes the toast at once.
 */
export function ToastHost({ sidebarCollapsed = false }: { sidebarCollapsed?: boolean }) {
  const { toasts, dismiss } = useToasts();
  const inViewer = useSyncExternalStore(subscribeModals, () => topModal() !== null);
  const layout = useLayout();
  // The screen, not the viewer or the open file: `?preview=` changes do not count.
  const [location] = useLocation();
  const screen = location.split("?")[0] ?? location;
  // An Undo whose items another operation has since moved or trashed would act on the wrong thing: withdraw it.
  useEffect(() => onOperationStart((keys) => { useToasts.getState().supersede(keys); }), []);
  const shown = useRef(screen);
  useEffect(() => {
    if (shown.current === screen) return;
    shown.current = screen;
    for (const toast of useToasts.getState().toasts) if (!toast.onAction) dismiss(toast.id);
  }, [screen, dismiss]);
  const offset =
    inViewer ? "@md:left-4" : layout === "sidebar" && !sidebarCollapsed
      ? "@md:left-[calc(var(--cf-size-sidebar-width)+var(--cf-space-4))]"
      : "@md:left-[calc(var(--cf-size-rail-width)+var(--cf-space-4))]";
  const host = (
    <div
      role="region"
      aria-label={t("toast.region")}
      data-component="ToastHost"
      className={cn(
        "pointer-events-none fixed inset-x-4 z-(--cf-z-toast)",
        // The viewer covers the bottom nav.
        inViewer ? "bottom-4" : "bottom-[calc(var(--cf-size-bnav-height)+var(--cf-space-4))]",
        "flex flex-col gap-2 @md:inset-x-auto @md:bottom-4 @md:w-(--cf-size-details-width)",
        offset,
      )}
    >
      {toasts.map((toast) => (
        <div key={toast.id} className="pointer-events-auto">
          <Toast
            message={toast.message}
            dismissLabel={t("act.dismiss")}
            {...(toast.actionLabel && toast.onAction
              ? {
                  actionLabel: toast.actionLabel,
                  onAction: () => {
                    dismiss(toast.id);
                    toast.onAction?.();
                    // The button goes with the toast; the list takes focus back so its keys keep working.
                    useFilesChrome.getState().requestListFocus();
                  },
                }
              : {})}
            onDismiss={() => {
              const hadFocus = document.activeElement?.closest('[data-component="Toast"]') !== null;
              dismiss(toast.id);
              if (hadFocus) useFilesChrome.getState().requestListFocus();
            }}
          />
        </div>
      ))}
    </div>
  );
  // In the viewer the toasts sit inside it, on its bottom left, so the person sees what an action in it did (AC-80.5).
  const modal = useSyncExternalStore(subscribeModals, topModal);
  return modal ? createPortal(host, modal) : host;
}
