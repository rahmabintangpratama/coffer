import { X } from "lucide-react";
import { Button } from "@/components/Button";
import { FileIcon } from "@/components/FileIcon";
import { t } from "@/lib/i18n";
import { isolate } from "@/lib/names";
import type { ConnectionSummary, RecentItem } from "@/lib/types";
import { fileHref, locationLabel } from "./links";

/** Recent files as rows: each opens the file, and can be taken out of the list (AC-81.6). */
export function RecentList({ connection, items, onRemove }: { connection: ConnectionSummary; items: readonly RecentItem[]; onRemove: (key: string) => void }) {
  const bucket = connection.bucket ?? "";
  const root = connection.prefix ?? "";
  return (
    <ul aria-label={t("home.recentLabel")} className="mt-3 flex flex-col divide-y divide-line border-y border-line">
      {items.map((item) => (
        <li key={item.key} data-component="RecentRow" className="flex items-center gap-1">
          <a
            href={fileHref(root, item.key)}
            className="flex min-h-(--cf-size-row-mobile) min-w-0 flex-1 items-center gap-3 py-2 hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
          >
            <FileIcon kind={item.fileKind} className="size-6 shrink-0" />
            <span className="min-w-0">
              <span className="block truncate font-medium" title={isolate(item.name)}><bdi>{item.name}</bdi></span>
              <span className="block truncate text-sm text-fg-muted">{locationLabel(bucket, root, item.key)}</span>
            </span>
          </a>
          <Button variant="ghost" iconOnly aria-label={t("home.recent.remove", { name: item.name })} title={t("home.recent.removeTitle")} icon={<X aria-hidden="true" className="size-5" />} onClick={() => { onRemove(item.key); }} />
        </li>
      ))}
    </ul>
  );
}
