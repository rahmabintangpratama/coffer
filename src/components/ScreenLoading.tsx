import { t } from "@/lib/i18n";

// Its own blocks rather than Skeleton: this is in the first bundle, and Skeleton brings the class merger with it.
const block = (size: string) => <div aria-hidden="true" data-component="Skeleton" className={`animate-pulse rounded-sm bg-subtle motion-reduce:animate-none ${size}`} />;

/** Stands in for a page whose code or copy is on its way, so the content area is never empty (AC-22.11, R-27). */
export function ScreenLoading({ page = false }: { /** Alone on the screen, before there is a shell around it. */ page?: boolean }) {
  const body = (
    <div role="status" aria-busy="true" aria-label={t("app.loading")} data-component="ScreenLoading" className="flex min-h-40 flex-col gap-3">
      {block("h-8 w-40")}
      {block("h-14 w-full")}
      {block("h-14 w-full")}
    </div>
  );
  if (!page) return body;
  return (
    <div className="cf-root min-h-dvh">
      <div className="cf-app min-h-dvh bg-app p-4">{body}</div>
    </div>
  );
}
