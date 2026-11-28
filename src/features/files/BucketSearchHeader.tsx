import { X } from "lucide-react";
import { Button } from "@/components/Button";
import { t } from "@/lib/i18n";
import type { BucketScan } from "./useBucketScan";

/** The heading, progress and count above the results of "Search all of {bucket}" (AC-23.6). The rows are the file list's. */
export function BucketSearchHeader({ bucket, query, scan, matches, showHidden, onCancel, onBack }: { bucket: string; query: string; scan: BucketScan; matches: number; showHidden: boolean; onCancel: () => void; onBack: () => void }) {
  const count = scan.objects.length.toLocaleString();
  const status =
    scan.phase === "running" ? t("search.everywhere.running", { count })
      : scan.phase === "done" ? t("search.everywhere.done", { count, bucket })
        : scan.phase === "capped" ? t("search.everywhere.capped", { count, bucket })
          : scan.phase === "cancelled" ? t("search.everywhere.cancelled", { count })
            : t("search.everywhere.error", { count });
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="bucket-search-title" className="min-w-0 flex-1 text-lg font-semibold">{t("search.everywhere.title", { bucket })}</h2>
        {scan.phase === "running" && <Button size="sm" onClick={onCancel}>{t("act.cancel")}</Button>}
        <Button size="sm" variant="ghost" icon={<X aria-hidden="true" className="size-4" />} onClick={onBack}>{t("search.everywhere.back")}</Button>
      </div>
      <p role="status" aria-live="polite" className={scan.phase === "error" ? "text-danger-fg" : "text-fg-muted"}>
        {status} {t("search.everywhere.matches", { count: matches })}
      </p>
      {!showHidden && <p className="text-sm text-fg-muted">{t("search.everywhere.hint")}</p>}
      {scan.phase !== "running" && matches === 0 && <p className="py-8 text-center">{t("search.everywhere.none", { bucket, q: query })}</p>}
    </div>
  );
}
