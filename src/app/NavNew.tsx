import { cn } from "@/lib/utils";

/**
 * The place for New under the mark (AC-22.10). A page that creates things draws its menu in it; elsewhere it stays
 * empty at the height of the button, so the destinations do not move from page to page.
 */
export function NavNew({ id, iconOnly }: { id: string; iconOnly: boolean }) {
  return <div id={id} data-component="NavNewSlot" className={cn("my-2 flex min-h-(--cf-size-control-md) shrink-0 items-center", iconOnly ? "justify-center" : "justify-start")} />;
}
