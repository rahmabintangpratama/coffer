import { useEffect, useRef, useState } from "react";
import { cachedListing, changesTo, keepListing, noteCount, scopeOf } from "@/lib/s3/inventory";
import type { ObjectInfo } from "@/lib/s3/list-all";
import type { ConnectionSummary } from "@/lib/types";
import { SCAN_CAP } from "./searchAll";

export type ScanPhase = "running" | "done" | "capped" | "cancelled" | "error";

export interface BucketScan {
  phase: ScanPhase;
  objects: readonly ObjectInfo[];
}

const fresh: BucketScan = { phase: "running", objects: [] };
const finished = (scan: BucketScan) => scan.phase === "done" || scan.phase === "capped";

/**
 * The full listing a bucket search reads (AC-23.6): every key under the root with no delimiter, page by page, up to
 * SCAN_CAP. A finished listing is kept for the session, so the next search makes no request until Coffer changes the
 * bucket. Turning `active` off cancels the scan. A new `run` reads again; a listing already shown stays until the new
 * one is complete, so the results (and an open viewer) do not empty on the way.
 */
export function useBucketScan(connection: ConnectionSummary, active: boolean, run: string): BucketScan & { cancel: () => void } {
  const scope = scopeOf(connection);
  const [scan, setScan] = useState<BucketScan>(fresh);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!active) return;
    const abort = new AbortController();
    controller.current = abort;
    const bucket = connection.bucket ?? "";
    void (async () => {
      const cached = cachedListing(scope);
      const since = changesTo(bucket);
      let objects: ObjectInfo[] = [];
      // Read through a call: the signal changes while the scan awaits, which type narrowing cannot see.
      const ended = () => abort.signal.aborted;
      // Waiting a turn keeps every state change out of the effect itself.
      await Promise.resolve();
      if (ended()) return;
      if (cached) {
        setScan({ phase: cached.capped ? "capped" : "done", objects: cached.objects });
        return;
      }
      const show = (next: BucketScan) => { setScan((current) => (finished(current) && !finished(next) ? current : next)); };
      show(fresh);
      const keep = (capped: boolean) => {
        keepListing(scope, bucket, { objects, capped }, since);
        noteCount(scope, objects.length);
        setScan({ phase: capped ? "capped" : "done", objects });
      };
      try {
        const { clientFor, listUnder } = await import("@/lib/s3");
        for await (const page of listUnder(clientFor(connection), { bucket, prefix: connection.prefix ?? "", signal: abort.signal })) {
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
  }, [active, run, scope, connection]);

  const cancel = () => {
    controller.current?.abort();
    setScan((current) => (current.phase === "running" ? { ...current, phase: "cancelled" } : current));
  };
  return { ...scan, cancel };
}
