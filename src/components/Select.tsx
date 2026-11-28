import { ChevronDown } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * A native <select> with the browser's arrow replaced by the app's chevron, so every engine draws it the same and
 * it never sits against the border. The keyboard and the phone pickers are the browser's own.
 */
export function Select({ className, wrapperClassName, children, ...rest }: ComponentProps<"select"> & { wrapperClassName?: string }) {
  return (
    <span data-component="Select" className={cn("relative inline-flex", wrapperClassName)}>
      {/* The padding comes last, so a caller's px-* cannot take the room the chevron needs. */}
      <select {...rest} className={cn("peer w-full cursor-pointer", className, "appearance-none pr-9")}>
        {children}
      </select>
      {/* currentColor, so forced-colors mode gives it the system text colour like the label. */}
      <ChevronDown
        aria-hidden="true"
        data-component="SelectChevron"
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-fg-muted peer-hover:text-fg peer-focus-visible:text-fg peer-disabled:text-fg-disabled"
      />
    </span>
  );
}
