import { Plus } from "lucide-react";
import { Button } from "@/components/Button";
import { canWrite } from "@/features/readonly";
import { useFilesChrome } from "@/features/files/chrome";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useSession } from "./session";

/**
 * The place for New under the mark (AC-22.10). A page that creates things puts its menu in the slot; everywhere else,
 * and on a read-only key, the button stays where it is, off, with the reason as its title.
 */
export function NavNew({ id, iconOnly }: { id: string; iconOnly: boolean }) {
  const claimed = useFilesChrome((state) => state.newClaimed);
  const readOnly = useSession((state) => state.connection !== null && !canWrite(state.connection));
  const icon = <Plus aria-hidden="true" className="size-5" />;
  const reason = readOnly ? t("nav.newReadOnly") : t("nav.newElsewhere");
  return (
    <div className={cn("my-2 flex min-h-(--cf-size-control-md)", iconOnly ? "justify-center" : "justify-start")}>
      <div id={id} className="flex empty:hidden" />
      {!claimed &&
        (iconOnly ? (
          <Button variant="primary" iconOnly disabled aria-label={t("act.new")} title={reason} icon={icon} />
        ) : (
          <Button variant="primary" disabled title={reason} icon={icon}>{t("act.new")}</Button>
        ))}
    </div>
  );
}
