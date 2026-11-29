import { useEffect, useRef, useState } from "react";
import { cachedListing, changesTo, keepListing, listingIsStale, listingReadAt, noteCount, scopeOf } from "@/lib/s3/inventory";
import type { ObjectInfo } from "@/lib/s3/list-all";
import type { ConnectionSummary } from "@/lib/types";
import { SCAN_CAP } from "./searchAll";

export type ScanPhase = "running" | "done" | "capped" | "cancelled" | "error";

export interface BucketScan {
  phase: ScanPhase;
  objects: readonly ObjectInfo[];
  /** When a finished listing was read, in ms. */
  readAt?: number;
}

const fresh: BucketScan = { phase: "running", objects: [] };
const finished = (scan: BucketScan) => scan.phase === "done" || scan.phase === "capped";
function scanOf(scope: string): BucketScan | undefined {
  const listing = cachedListing(scope);
  const readAt = listingReadAt(scope);
  if (!listing) return undefined;
  return { phase: listing.capped ? "capped" : "done", objects: listing.objects, ...(readAt === undefined ? {} : { readAt }) };
}

/**
 * The full listing a bucket search reads (AC-23.6): every key under the root with no delimiter, page by page, up to
 * SCAN_CAP. A finished listing is kept for the session and answers in the same render, with no request until Coffer
 * changes the bucket. An old one (LISTING_TTL_MS) is also read again behind its results, but only when a search is asked
 * for (`asks` grew): typing never makes a request. Turning `active` off cancels the scan. A listing already shown stays
 * until a new one is complete, so the results (and an open viewer) do not empty on the way.
 */
export function useBucketScan(connection: ConnectionSummary, active: boolean, run: string, asks: number): BucketScan & { cancel: () => void } {
  const scope = scopeOf(connection);
  const [scan, setScan] = useState<BucketScan>(fresh);
  const controller = useRef<AbortController | null>(null);
  const cached = active ? scanOf(scope) : undefined;
  const answered = useRef(0);

  useEffect(() => {
    if (!active) return;
    const abort = new AbortController();
    controller.current = abort;
    const bucket = connection.bucket ?? "";
    void (async () => {
      const kept = scanOf(scope);
      const since = changesTo(bucket);
      let objects: ObjectInfo[] = [];
      // Read through a call: the signal changes while the scan awaits, which type narrowing cannot see.
      const ended = () => abort.signal.aborted;
      // Waiting a turn keeps every state change out of the effect itself.
      await Promise.resolve();
      if (ended()) return;
      const requested = asks > answered.current;
      answered.current = asks;
      if (kept) {
        // Held in state too, so it stays on screen if the cache is dropped before a new listing is complete.
        setScan(kept);
        if (!requested || !listingIsStale(scope)) return;
      }
      const show = (next: BucketScan) => { setScan((current) => (finished(current) && !finished(next) ? current : next)); };
      show(fresh);
      const keep = (capped: boolean) => {
        keepListing(scope, bucket, { objects, capped }, since);
        noteCount(scope, objects.length);
        setScan({ phase: capped ? "capped" : "done", objects, readAt: Date.now() });
      };
      try {
        const { clientFor, listUnder } = await import("@/lib/s3");
        for await (const page of listUnder(clientFor(connection), { bucket, prefix: connection.prefix ?? "", signal: abort.signal })) {
          // A page that was already on its way when the scan was cancelled changes nothing.
          if (ended()) return;
          objects = objects.concat(page);
          if (objects.length >= SCAN_CAP) {
            keep(true);
            return;
          }
          show({ phase: "running", objects });
        }
        keep(false);
      } catch {
        // A scan stopped by new input says nothing; Cancel has already said it was stopped.
        if (!ended()) show({ phase: "error", objects });
      }
    })();
    return () => { abort.abort(); };
    // A new `run` means Coffer changed the bucket: the listing was dropped, and the scan starts over.
  }, [active, run, asks, scope, connection]);

  const cancel = () => {
    controller.current?.abort();
    setScan((current) => (current.phase === "running" ? { ...current, phase: "cancelled" } : current));
  };
  return { ...(cached ?? scan), cancel };
}
