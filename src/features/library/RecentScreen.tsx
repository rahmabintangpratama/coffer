import { useRef } from "react";
import { Button } from "@/components/Button";
import { Skeleton } from "@/components/Skeleton";
import { t } from "@/lib/i18n";
import type { ConnectionSummary } from "@/lib/types";
import { RecentList } from "./RecentList";
import { type NotifyWithUndo, useRecent, useRecentActions } from "./useLibrary";

/** Every recent file of the connection, at most 50 (AC-81.4). */
export function RecentScreen({ connection, notify }: { connection: ConnectionSummary; notify: NotifyWithUndo }) {
  const query = useRecent(connection);
  const { remove, clear } = useRecentActions(connection, notify);
  const heading = useRef<HTMLHeadingElement>(null);
  const items = query.data ?? [];
  return (
    <section data-component="RecentScreen">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold">{t("home.recentLabel")}</h1>
        {items.length > 0 && <Button variant="link" onClick={() => { heading.current?.focus(); void clear(); }}>{t("home.recent.clear")}</Button>}
      </div>
      {query.isPending && <Skeleton className="mt-6 h-14 w-full" />}
      {query.isSuccess && items.length === 0 && (
        <div data-component="EmptyState" className="mt-10 text-center">
          <h2 className="text-lg font-semibold">{t("home.recent.emptyTitle")}</h2>
          <p className="mt-1 text-fg-muted">{t("home.recent.emptyBody")}</p>
          <a href="#/files" className="btn-secondary mt-4 inline-flex min-h-(--cf-size-touch-min) items-center rounded-sm border px-4 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
            {t("home.recent.emptyCta")}
          </a>
        </div>
      )}
      {items.length > 0 && <RecentList connection={connection} items={items} onRemove={(key) => { heading.current?.focus(); void remove(key); }} />}
    </section>
  );
}
