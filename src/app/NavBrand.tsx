import type { ReactNode } from "react";
import { CofferMark } from "@/components/CofferMark";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** The top of the rail and the sidebar, the same on every page (AC-22.2): the mark, the name where there is room, and what the nav puts beside it. */
export function NavBrand({ wordmark, stacked = false, children }: { wordmark: boolean; stacked?: boolean; children?: ReactNode }) {
  return (
    <div data-component="NavBrand" className={cn("flex min-h-(--cf-size-touch-min) items-center gap-2", stacked ? "flex-col justify-center" : "justify-between")}>
      <span className="flex min-w-0 items-center gap-2 px-1">
        <CofferMark size={8} {...(wordmark ? {} : { label: t("app.name") })} />
        {wordmark && <span className="truncate text-lg font-semibold">{t("app.name")}</span>}
      </span>
      {children}
    </div>
  );
}
