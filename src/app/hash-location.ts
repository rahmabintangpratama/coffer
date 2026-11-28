import { useHashLocation } from "wouter/use-hash-location";

/**
 * wouter's hash location with the query left out of the path. The viewer puts `?preview=<key>` in the fragment, which
 * would keep `/files?preview=…` from matching `/files/*?` (the viewer did not open at the bucket root) and would count as
 * a new screen in the shell, which moved focus to the page and scrolled it to the top. Files reads the query itself.
 */
function useAppLocationHook(options?: Parameters<typeof useHashLocation>[0]): ReturnType<typeof useHashLocation> {
  const [location, navigate] = useHashLocation(options);
  const cut = location.indexOf("?");
  return [cut === -1 ? location : location.slice(0, cut), navigate];
}

/** Links and `href`s stay fragment addresses, as with wouter's own hook. */
export const useAppLocation = Object.assign(useAppLocationHook, { hrefs: (href: string) => `#${href}` });
