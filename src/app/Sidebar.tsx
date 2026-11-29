import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { Button } from "@/components/Button";
import { SIDEBAR_NEW_ID } from "@/components/layout";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ConnectionSwitch } from "./ConnectionSwitch";
import { mainDestinations } from "./nav-items";
import { NavBrand } from "./NavBrand";
import { NavLink } from "./NavLink";
import { NavNew } from "./NavNew";

/** Sidebar from 1024 px. Collapsing keeps the icons and moves the labels to the accessible name and the title. */
export function Sidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const label = collapsed ? t("nav.sidebar.expand") : t("nav.sidebar.collapse");
  return (
    <nav
      aria-label={t("nav.sidebar.label")}
      data-component="Sidebar"
      data-collapsed={collapsed}
      className={cn(
        // Sticky at the height of the screen: the page scrolls (the lists use the window virtualizer), the sidebar does not.
        "sticky top-0 hidden h-dvh shrink-0 flex-col gap-1 overflow-y-auto border-r border-line bg-surface p-2 @lg:flex",
        collapsed ? "w-(--cf-size-rail-width)" : "w-(--cf-size-sidebar-width)",
      )}
    >
      <NavBrand wordmark={!collapsed} stacked={collapsed}>
        <Button variant="ghost" iconOnly aria-label={label} title={label} aria-expanded={!collapsed} icon={<Icon aria-hidden="true" className="size-5" />} onClick={onToggle} />
      </NavBrand>
      <NavNew id={SIDEBAR_NEW_ID} iconOnly={collapsed} />
      <div className="flex flex-1 flex-col gap-1">
        {mainDestinations.map((destination) => (
          <NavLink
            key={destination.id}
            destination={destination}
            label={t(destination.labelKey)}
            layout="row"
            iconOnly={collapsed}
            tooltip={collapsed}
            className={collapsed ? "justify-center px-0" : ""}
          />
        ))}
      </div>
      <ConnectionSwitch variant={collapsed ? "icon" : "block"} className={collapsed ? "self-center" : "w-full"} />
    </nav>
  );
}
