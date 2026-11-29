import { Search, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./Button";

/** The id the `/` shortcut looks for: the pill lives in the app bar, away from the list that owns the shortcut. */
export const SEARCH_PILL_ID = "coffer-search";

/**
 * Pill search field (design: SearchPill). Esc clears, then blurs. The label is the
 * placeholder, as the design asks; the clear button's name comes in as a prop.
 */
export function SearchPill({ value, onChange, onSubmit, placeholder, clearLabel, hint, className }: { value: string; onChange: (value: string) => void; onSubmit?: () => void; placeholder: string; clearLabel: string; /** What Enter does, shown under the field while it has focus. */ hint?: string | undefined; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const hintId = useId();
  const hinting = focused && hint !== undefined && hint !== "";
  return (
    <div data-component="SearchPill" className={cn("relative w-full @md:max-w-180", className)}>
      <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-fg-muted" />
      <input
        ref={input}
        id={SEARCH_PILL_ID}
        type="search"
        enterKeyHint="search"
        value={value}
        aria-label={placeholder}
        aria-describedby={hinting ? hintId : undefined}
        onFocus={() => { setFocused(true); }}
        onBlur={() => { setFocused(false); }}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => { onChange(event.target.value); }}
        onKeyDown={(event) => {
          // Enter that ends an input method's composition is not a search.
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onSubmit?.();
            return;
          }
          if (event.key !== "Escape") return;
          if (value === "") input.current?.blur();
          else onChange("");
        }}
        className={cn(
          "h-12 w-full rounded-full border border-line bg-surface pl-10 text-md text-fg placeholder:text-fg-muted @md:h-11 @md:text-base",
          // Room for the clear button only while it is there: the empty pill gives it to the placeholder.
          value === "" ? "pr-4" : "pr-11",
          "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus [&::-webkit-search-cancel-button]:hidden",
        )}
      />
      {/* Over the row below rather than pushing it, and out of the pointer's way. */}
      {hinting && (
        <p id={hintId} className="pointer-events-none absolute top-full left-0 z-(--cf-z-sticky) mt-1 max-w-full truncate rounded-md border border-line bg-elevated px-3 py-1 text-sm text-fg-muted shadow-overlay">
          {hint}
        </p>
      )}
      {value !== "" && (
        <Button
          variant="ghost"
          iconOnly
          aria-label={clearLabel}
          icon={<X aria-hidden="true" className="size-4" />}
          onClick={() => { onChange(""); input.current?.focus(); }}
          className="absolute top-1/2 right-1 -translate-y-1/2"
        />
      )}
    </div>
  );
}
