import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { Button } from "@/components/Button";
import { formatBytes } from "@/lib/format";
import { isolate } from "@/lib/names";
import { t, type CopyKey } from "@/lib/i18n";
import { discardPaused, resumePaused, startOverPaused } from "./paused";
import { dismissTransfer, cancelTransfer, retryTransfer } from "./queue";
import { type OperationRow, type PausedProblem, type PausedUpload, type Transfer, useTransfers } from "./store";

const errorCopy: Record<string, CopyKey> = {
  accessDenied: "upl.error.denied",
  network: "upl.error.network",
  cors: "upl.error.cors",
  quota: "upl.error.quota",
  throttled: "upl.error.throttled",
  busy: "upl.resume.busy",
};

function OperationProgress({ row }: { row: OperationRow }) {
  const percent = row.total === 0 ? 0 : Math.floor((row.done / row.total) * 100);
  const text = t("op.progress", { done: row.done.toLocaleString(), total: row.total.toLocaleString() });
  return (
    <li data-component="TransferRow" data-status="running" data-kind="operation" className="py-2">
      <p className="truncate text-base" title={isolate(row.name)}>{row.title ?? t("op.title", { name: row.name })}</p>
      <div role="progressbar" aria-label={row.title ?? t("op.title", { name: row.name })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={text} className="mt-1 h-1.5 overflow-hidden rounded-full bg-subtle">
        <div className="h-full bg-accent" style={{ width: `${percent.toString()}%` }} />
      </div>
      <p className="mt-1 text-sm text-fg-muted">{text}</p>
    </li>
  );
}

function ProgressRow({ transfer }: { transfer: Transfer }) {
  const percent = transfer.size === 0 ? (transfer.status === "done" ? 100 : 0) : Math.floor((transfer.bytesDone / transfer.size) * 100);
  const text =
    transfer.status === "queued"
      ? t("upl.row.queued")
      : transfer.status === "waiting"
        ? t("upl.waitingUnlock")
        : transfer.status === "done"
          ? t("upl.row.done")
          : t("upl.progress", { percent, done: formatBytes(transfer.bytesDone), total: formatBytes(transfer.size) });
  const failed = transfer.status === "failed";
  // Continuing reads the parts already there, which is a permission of its own: say so rather than "can't write".
  const reason: CopyKey = transfer.resumed === true && transfer.error === "accessDenied" ? "upl.resume.denied" : errorCopy[transfer.error ?? ""] ?? "upl.error.generic";
  return (
    <li data-component="TransferRow" data-status={transfer.status} className="flex items-start gap-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-base" title={isolate(transfer.name)}><bdi>{transfer.name}</bdi></p>
        {failed ? (
          <p role="alert" className="text-sm text-danger-fg">{t(reason)}</p>
        ) : (
          <>
            <div
              role="progressbar"
              aria-label={isolate(transfer.name)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-valuetext={text}
              className="mt-1 h-1.5 overflow-hidden rounded-full bg-subtle"
            >
              <div className="h-full bg-accent" style={{ width: `${percent.toString()}%` }} />
            </div>
            <p className="mt-1 text-sm text-fg-muted">{text}</p>
          </>
        )}
        {transfer.restarted === true && <p role="status" className="text-sm text-fg-muted">{t("upl.resume.restarted")}</p>}
      </div>
      {failed && <Button size="sm" onClick={() => { retryTransfer(transfer.id); }}>{t("act.retry")}</Button>}
      {transfer.status !== "done" && (
        <Button
          variant="ghost"
          iconOnly
          aria-label={`${t("act.cancelItem")}: ${isolate(transfer.name)}`}
          icon={<X aria-hidden="true" className="size-4" />}
          onClick={() => { cancelTransfer(transfer.id); }}
        />
      )}
    </li>
  );
}

const problemCopy: Record<PausedProblem, CopyKey> = { mismatch: "upl.resume.mismatch", changed: "upl.resume.changed", busy: "upl.resume.busy", discardFailed: "upl.resume.discardFailed" };

/** A paused upload (FR-42): choose its file again, or discard it. One whose file cannot be checked can only be discarded. */
function PausedRow({ row }: { row: PausedUpload }) {
  const picker = useRef<HTMLInputElement>(null);
  const part = Math.min(row.partsDone + 1, row.partsTotal);
  const checkable = row.record.sample !== undefined;
  return (
    <li data-component="TransferRow" data-status="paused" className="py-2">
      <p className="text-base font-semibold">{t("upl.resume.title")}</p>
      <p className="text-sm break-words text-fg-muted">{checkable ? t("upl.resume.body", { name: row.name, part, total: row.partsTotal }) : t("upl.resume.unverifiable", { name: row.name })}</p>
      {row.problem !== undefined && <p role="alert" className="mt-1 text-sm text-danger-fg">{t(problemCopy[row.problem], { name: row.record.file?.name ?? row.name })}</p>}
      {checkable && <input
        ref={picker}
        type="file"
        hidden
        data-testid="resume-file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Emptied, so that choosing the same file again is heard.
          event.target.value = "";
          if (file) void resumePaused(row, file);
        }}
      />}
      <div className="mt-2 flex flex-wrap gap-2">
        {checkable && <Button size="sm" variant="primary" aria-label={`${t("upl.resume.cta")}: ${isolate(row.name)}`} onClick={() => { picker.current?.click(); }}>{t("upl.resume.cta")}</Button>}
        {row.problem === "changed" && <Button size="sm" aria-label={`${t("upl.resume.startOver")}: ${isolate(row.name)}`} onClick={() => { void startOverPaused(row); }}>{t("upl.resume.startOver")}</Button>}
        <Button size="sm" aria-label={`${t("upl.resume.discard")}: ${isolate(row.name)}`} onClick={() => { void discardPaused(row); }}>{t("upl.resume.discard")}</Button>
      </div>
    </li>
  );
}

/**
 * Uploads, background moves and the uploads a reload paused (FR-44, FR-42). Full width above the
 * bottom nav below 768 px; 360 px at the bottom right from 768 px. Progress is
 * a role=progressbar with a text value.
 */
export function TransferPanel() {
  const { transfers, paused, operations, collapsed, setCollapsed, clearDone } = useTransfers();
  const panel = useRef<HTMLElement>(null);
  const visible = transfers.length > 0 || paused.length > 0 || operations.length > 0;

  // The panel is fixed over the bottom of the page (full width on a phone, a card at the right from 768 px). Its height goes to `--cf-tray-height`, which the page keeps as
  // bottom padding, so the last row or button can always be scrolled above it (a button under the panel could not be reached).
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    const root = document.documentElement;
    const publish = () => { root.style.setProperty("--cf-tray-height", `${Math.ceil(element.getBoundingClientRect().height).toString()}px`); };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--cf-tray-height");
    };
  }, [visible]);

  if (!visible) return null;

  const busy = transfers.filter((transfer) => transfer.status === "queued" || transfer.status === "waiting" || transfer.status === "running").length;
  const failed = transfers.filter((transfer) => transfer.status === "failed").length;
  const done = transfers.filter((transfer) => transfer.status === "done").length;
  const first = operations[0];
  const title =
    busy > 0
      ? t("upl.title.running", { count: busy })
      : first
        ? t("op.title", { name: first.name })
      : failed > 0
        ? t("upl.title.failed", { count: failed })
        : paused.length > 0
          ? t("upl.title.paused")
          : t("upl.title.done", { count: done });
  // Paused uploads are not dismissed from here: each is continued or discarded.
  const finished = busy === 0 && operations.length === 0 && done + failed > 0;

  return (
    <section
      ref={panel}
      aria-label={t("upl.label")}
      data-component="TransferPanel"
      data-surface="elevated"
      className={
        "fixed inset-x-0 bottom-(--cf-size-bnav-height) z-(--cf-z-tray) border-t border-line bg-elevated shadow-overlay " +
        "@md:inset-x-auto @md:right-4 @md:bottom-4 @md:w-(--cf-size-details-width) @md:rounded-lg @md:border"
      }
    >
      <div className="flex items-center gap-2 px-4 py-2">
        <h2 aria-live="polite" className="flex-1 text-base font-semibold">{title}</h2>
        {collapsed && paused.length > 0 && (
          <span data-testid="paused-badge" className="rounded-full bg-accent-subtle px-2 text-sm font-semibold text-accent-fg">
            <span aria-hidden="true">{paused.length}</span>
            <span className="sr-only">{t("upl.resume.badge", { count: paused.length })}</span>
          </span>
        )}
        {finished && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              clearDone();
              for (const transfer of transfers) if (transfer.status === "failed") dismissTransfer(transfer.id);
            }}
          >
            {t("act.dismiss")}
          </Button>
        )}
        <Button
          variant="ghost"
          iconOnly
          aria-expanded={!collapsed}
          aria-label={collapsed ? t("act.show") : t("act.collapse")}
          icon={collapsed ? <ChevronUp aria-hidden="true" className="size-5" /> : <ChevronDown aria-hidden="true" className="size-5" />}
          onClick={() => { setCollapsed(!collapsed); }}
        />
      </div>
      {!collapsed && (
        <ul className="max-h-64 overflow-y-auto px-4 pb-2">
          {paused.map((row) => <PausedRow key={row.id} row={row} />)}
          {operations.map((row) => <OperationProgress key={row.id} row={row} />)}
          {transfers.map((transfer) => <ProgressRow key={transfer.id} transfer={transfer} />)}
        </ul>
      )}
    </section>
  );
}
