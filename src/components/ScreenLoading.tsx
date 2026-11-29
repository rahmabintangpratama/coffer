import { t } from "@/lib/i18n";
import { Skeleton } from "./Skeleton";

/** Stands in for a page whose code or copy is on its way, so the content area is never empty (AC-22.11, R-27). */
export function ScreenLoading({ page = false }: { /** Alone on the screen, before there is a shell around it. */ page?: boolean }) {
  const body = (
    <div role="status" aria-busy="true" aria-label={t("app.loading")} data-component="ScreenLoading" className="flex min-h-40 flex-col gap-3">
      <Skeleton className="h-8 w-40" />
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-14 w-full" />
    </div>
  );
  if (!page) return body;
  return (
    <div className="cf-root min-h-dvh">
      <div className="cf-app min-h-dvh bg-app p-4">{body}</div>
    </div>
  );
}
