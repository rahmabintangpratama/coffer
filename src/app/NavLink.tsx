import { Link, useLocation } from "wouter";
import { CURRENT_ITEM } from "@/components/navStyle";
import { useFilesChrome } from "@/features/files/chrome";
import { cn } from "@/lib/utils";
import type { Destination } from "./nav-items";
import { isActiveRoute } from "./routes";
import { useSession } from "./session";

interface NavLinkProps {
  destination: Destination;
  label: string;
  /** stacked: icon over label (rail, bottom bar). row: icon beside label. */
  layout: "stacked" | "row";
  onNavigate?: () => void;
  className?: string;
  /** Hide the visible label but keep it as the accessible name. */
  iconOnly?: boolean;
  /** Show the label as a title on hover: the rail and the collapsed sidebar. */
  tooltip?: boolean;
}

/** A link to a destination. It marks itself with aria-current="page" and data-status="active". */
export function NavLink({ destination, label, layout, onNavigate, className, iconOnly = false, tooltip = false }: NavLinkProps) {
  const [location] = useLocation();
  const active = isActiveRoute(destination.to, location);
  const Icon = destination.icon;
  // From another screen Files reopens the folder last seen for this connection; on Files it goes to the top.
  const connectionId = useSession((state) => state.connection?.id);
  const last = useFilesChrome((state) => (destination.id === "files" && connectionId !== undefined ? state.lastFolder[connectionId] : undefined));
  const href = last !== undefined && !active ? last : destination.to;
  return (
    <Link
      href={href}
      {...(onNavigate ? { onClick: onNavigate } : {})}
      aria-current={active ? "page" : undefined}
      data-status={active ? "active" : "inactive"}
      {...(tooltip ? { title: label } : {})}
      className={cn(
        "flex items-center rounded-md text-fg",
        "min-h-(--cf-size-touch-min) min-w-(--cf-size-touch-min)",
        "hover:bg-hover active:bg-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
        layout === "stacked" ? "flex-col justify-center gap-0.5 px-1 py-1 text-sm" : "gap-3 px-3 py-2 text-base",
        CURRENT_ITEM,
        className,
      )}
    >
      <span className={cn("flex items-center justify-center", layout === "stacked" ? "h-8 w-14" : "size-6")}>
        <Icon aria-hidden="true" className="size-6" />
      </span>
      <span className={iconOnly ? "sr-only" : undefined}>{label}</span>
    </Link>
  );
}
