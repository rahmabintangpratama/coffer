import { RAIL_NEW_ID } from "@/components/layout";
import { t } from "@/lib/i18n";
import { ConnectionSwitch } from "./ConnectionSwitch";
import { mainDestinations } from "./nav-items";
import { NavBrand } from "./NavBrand";
import { NavLink } from "./NavLink";
import { NavNew } from "./NavNew";

/** Navigation rail for 768 to 1023 px. */
export function NavRail() {
  return (
    <nav
      aria-label={t("nav.sidebar.label")}
      data-component="NavRail"
      className="sticky top-0 hidden h-dvh w-(--cf-size-rail-width) shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-line bg-surface px-1 py-2 @md:flex @lg:hidden"
    >
      <NavBrand wordmark={false} />
      <NavNew id={RAIL_NEW_ID} iconOnly />
      {mainDestinations.map((destination) => (
        <NavLink
          key={destination.id}
          destination={destination}
          label={t(destination.labelKey)}
          layout="stacked"
          tooltip
          className="w-full"
        />
      ))}
      <div className="mt-auto">
        <ConnectionSwitch variant="icon" />
      </div>
    </nav>
  );
}
