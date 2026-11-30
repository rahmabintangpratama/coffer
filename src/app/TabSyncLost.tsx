import { useEffect, useRef } from "react";
import { t } from "@/lib/i18n";

/**
 * What a tab shows once it cannot hear Lock and Forget from the other tabs (AC-9.10). It is in the first bundle, with its
 * copy, so it needs nothing that could fail to load; a plain button keeps the Button component's code out of that bundle.
 */
export function TabSyncLost() {
  const reload = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    document.title = `${t("app.syncLost.title")} · ${t("app.name")}`;
    reload.current?.focus();
  }, []);
  return (
    <div className="cf-root min-h-dvh">
      <div className="cf-app flex min-h-dvh flex-col justify-center bg-app text-fg">
        <main className="mx-auto flex w-full max-w-(--cf-size-details-width) flex-col items-start gap-4 p-6">
          <div role="alert" className="flex flex-col gap-2">
            <h1 className="text-xl font-semibold">{t("app.syncLost.title")}</h1>
            <p className="text-base text-fg-muted">{t("app.syncLost.body")}</p>
          </div>
          <button
            ref={reload}
            type="button"
            className="btn-primary inline-flex h-(--cf-size-control-md) min-h-(--cf-size-touch-min) cursor-pointer items-center justify-center rounded-sm px-5 text-base font-semibold @md:min-h-0"
            onClick={() => { window.location.reload(); }}
          >
            {t("app.syncLost.reload")}
          </button>
        </main>
      </div>
    </div>
  );
}
