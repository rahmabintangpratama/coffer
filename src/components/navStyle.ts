/**
 * The one mark of the current item, in the rail, the sidebar, the bottom bar, the More sheet and the Settings list
 * (AC-22.8): a pill behind the whole row or tile. Used on elements that carry `aria-current="page"`.
 */
export const CURRENT_ITEM = "aria-[current=page]:bg-accent-subtle aria-[current=page]:font-semibold aria-[current=page]:text-accent-fg aria-[current=page]:hover:bg-accent-subtle";

/** The same mark for the control that leads to the current page without being its link: More on a phone. */
export const CURRENT_WITHIN = "aria-[current=true]:bg-accent-subtle aria-[current=true]:font-semibold aria-[current=true]:text-accent-fg aria-[current=true]:hover:bg-accent-subtle";
