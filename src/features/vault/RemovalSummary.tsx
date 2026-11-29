import { t } from "@/lib/i18n";
import type { RemovalPlan } from "./ConnectionsSettings";

/** What removing a connection takes out of this browser, and what it leaves (AC-102.5). Shown before every removal. */
export function RemovalSummary({ plan }: { plan: RemovalPlan }) {
  const counts = [
    plan.transfers > 0 ? t("conn.removeTransfers", { count: plan.transfers }) : null,
    plan.uploads > 0 ? t("conn.removeUploads", { count: plan.uploads }) : null,
    plan.starred > 0 ? t("conn.removeStarred", { count: plan.starred }) : null,
    plan.recent > 0 ? t("conn.removeRecent", { count: plan.recent }) : null,
  ].filter((line): line is string => line !== null);
  return (
    <div data-component="RemovalSummary">
      <p className="text-base">{t("conn.removeBody")}</p>
      <ul className="mt-3 list-disc pl-5 text-base">
        <li>{t("conn.removeKeys")}</li>
        {counts.map((line) => <li key={line}>{line}</li>)}
      </ul>
      <p className="mt-3 text-sm text-fg-muted">{t("conn.removeKeep")}</p>
    </div>
  );
}
