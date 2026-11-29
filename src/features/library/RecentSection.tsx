import { useRef } from "react";
import { Button } from "@/components/Button";
import { t } from "@/lib/i18n";
import type { ConnectionSummary } from "@/lib/types";
import { RecentList } from "./RecentList";
import { type NotifyWithUndo, useRecent, useRecentActions } from "./useLibrary";

/** How many Home shows (AC-24.2). */
export const HOME_RECENT = 5;

/** Recent files on Home (FR-81, `S14_Home`): the latest from this browser's history; hidden while empty (AC-24.2). */
export function RecentSection({ connection, notify }: { connection: ConnectionSummary; notify: NotifyWithUndo }) {
  const query = useRecent(connection);
  const { remove, clear } = useRecentActions(connection, notify);
  const heading = useRef<HTMLHeadingElement>(null);
  const items = query.data ?? [];
  if (items.length === 0) return null;
  return (
    <section data-component="RecentSection" aria-labelledby="recent-heading" className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 ref={heading} id="recent-heading" tabIndex={-1} className="text-md font-semibold">{t("home.recentLabel")}</h2>
        <Button variant="link" onClick={() => void clear()}>{t("home.recent.clear")}</Button>
      </div>
      <RecentList connection={connection} items={items.slice(0, HOME_RECENT)} onRemove={(key) => { heading.current?.focus(); void remove(key); }} />
      {items.length > HOME_RECENT && (
        <a href="#/recent" className="mt-2 inline-flex min-h-(--cf-size-touch-min) items-center font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
          {t("home.recent.showAll")}
        </a>
      )}
    </section>
  );
}
