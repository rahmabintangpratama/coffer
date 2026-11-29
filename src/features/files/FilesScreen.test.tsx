import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LayoutContext } from "@/components/layout";
import { AppError } from "@/lib/s3/errors";
import { bucketChanged, changesTo, clearInventory, keepListing, LISTING_TTL_MS, noteCount, scopeOf } from "@/lib/s3/inventory";
import type { ListPage } from "@/lib/s3/list";
import type { ConnectionSummary } from "@/lib/types";
import FilesAppBar from "./AppBarContent";
import { FilesScreen } from "./FilesScreen";
import { useFilesChrome } from "./chrome";
import { useSelection } from "./selection";

const listPage = vi.fn<(client: unknown, options: { prefix: string; token?: string }) => Promise<ListPage>>();
vi.mock("./client", () => ({ getClient: () => Promise.resolve({}) }));
const head = vi.fn<(...args: unknown[]) => Promise<{ contentType: string }>>();
const prefetch = vi.fn<(...args: unknown[]) => Promise<boolean>>(() => Promise.resolve(false));
/** The keys a bucket search reads; each call is one full scan. */
const scans = vi.fn<(signal: AbortSignal) => AsyncGenerator<{ key: string; size: number; etag: string }[]>>();
vi.mock("@/lib/s3", () => ({
  listPage: (client: unknown, options: { prefix: string; token?: string }) => listPage(client, options),
  clientFor: () => ({}),
  readAheadClientFor: () => ({}),
  listUnder: (_client: unknown, options: { signal: AbortSignal }) => scans(options.signal),
  prefetchListing: (...args: unknown[]) => prefetch(...args),
  headObject: (...args: unknown[]) => head(...args),
  presignDownload: vi.fn(),
}));

const connection: ConnectionSummary = {
  id: "c1", name: "n", providerId: "custom", fields: {}, endpoint: "https://s3.example.test", region: "us-east-1",
  addressingStyle: "path", bucket: "photos", access: "readWrite", createdAt: "2026-01-01T00:00:00.000Z",
};
const settings = { view: "list", sort: { by: "name", dir: "asc" }, density: "comfortable", showHiddenFiles: false, confirmTrash: false } as const;
const page = (names: string[], next?: string, folders: string[] = []): ListPage => ({
  folders: folders.map((name) => ({ kind: "folder", key: `${name}/`, name })),
  files: names.map((name) => ({ kind: "file", key: name, name, size: 1536, lastModified: "2026-01-02T03:04:05Z", etag: "e", contentType: "", fileKind: "unknown" })),
  count: names.length + folders.length,
  ...(next === undefined ? {} : { nextToken: next }),
});

function renderScreen(layout: "compact" | "rail" | "sidebar" = "compact", over: Partial<Parameters<typeof FilesScreen>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LayoutContext value={layout}>
        {/* The search pill, chips and selection bar live in the app bar; its Files content is rendered here without the shell. */}
        <header>
          <FilesAppBar />
        </header>
        <FilesScreen connection={connection} settings={settings} onSettings={vi.fn()} notify={vi.fn()} onUseAnotherKey={vi.fn()} {...over} />
      </LayoutContext>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn(); });
  vi.stubGlobal("scrollTo", vi.fn());
  window.location.hash = "#/files";
});
afterEach(() => {
  vi.unstubAllGlobals();
  listPage.mockReset();
  scans.mockReset();
  head.mockReset();
  prefetch.mockClear();
  clearInventory();
  useSelection.getState().clear();
});

describe("FR-20 states", () => {
  it("shows a labelled loading state, then the rows", async () => {
    listPage.mockResolvedValue(page(["a.txt", "b.txt"]));
    renderScreen();
    expect(screen.getByRole("status", { name: "Loading files" })).toBeInTheDocument();
    expect(await screen.findByRole("row", { name: /a\.txt/ })).toBeInTheDocument();
  });

  it("empty bucket names the bucket", async () => {
    listPage.mockResolvedValue(page([]));
    renderScreen();
    expect(await screen.findByRole("heading", { name: "photos has no files yet" })).toBeInTheDocument();
  });

  it("empty folder says so", async () => {
    window.location.hash = "#/files/docs";
    listPage.mockResolvedValue(page([]));
    renderScreen();
    expect(await screen.findByRole("heading", { name: "This folder is empty" })).toBeInTheDocument();
    expect(listPage.mock.calls[0]?.[1].prefix).toBe("docs/");
  });

  it("AC-130.1 an error says files are not affected and Try again reloads", async () => {
    listPage.mockRejectedValueOnce(new AppError("network", { retryable: true }));
    renderScreen();
    expect(await screen.findByRole("alert")).toHaveTextContent("Your files are not affected");
    listPage.mockResolvedValue(page(["ok.txt"]));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("row", { name: /ok\.txt/ })).toBeInTheDocument();
  });

  it("AC-20.2 a phone row has the name over date and size", async () => {
    listPage.mockResolvedValue(page(["a.txt"]));
    renderScreen("compact");
    const row = await screen.findByRole("row", { name: /a\.txt/ });
    expect(within(row).getByText(/1\.5 KiB/)).toBeInTheDocument();
  });

  it("AC-20.2 from 768 px the list has Name, Last modified and File size columns", async () => {
    listPage.mockResolvedValue(page(["a.txt"]));
    renderScreen("rail");
    await screen.findByRole("row", { name: /a\.txt/ });
    for (const name of ["Name", "Last modified", "File size"]) expect(screen.getByRole("columnheader", { name })).toBeInTheDocument();
  });

  it("AC-20.1 shows folders before files", async () => {
    listPage.mockResolvedValue(page(["a.txt"], undefined, ["zeta"]));
    renderScreen();
    const rows = await screen.findAllByRole("row");
    expect(rows[0]).toHaveTextContent("zeta");
    expect(rows[1]).toHaveTextContent("a.txt");
  });

  it("AC-20.6 renders a hostile name as text", async () => {
    listPage.mockResolvedValue(page(["<img src=x onerror=alert(1)>.txt"]));
    renderScreen();
    await screen.findByRole("row", { name: /img src/ });
    expect(document.querySelector("img[src='x']")).toBeNull();
  });

  it("has no axe violations", async () => {
    listPage.mockResolvedValue(page(["a.txt", "b.txt"], undefined, ["dir"]));
    const { container } = renderScreen("rail");
    await screen.findByRole("row", { name: /a\.txt/ });
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe("FR-21 partial listing", () => {
  const big = (from: number, count: number) => Array.from({ length: count }, (_, i) => `f-${String(from + i).padStart(5, "0")}`);

  it("AC-21.1 stops at 2,000 items with the banner, and Load all continues", async () => {
    listPage.mockImplementation((_client, options) => {
      const index = options.token === undefined ? 0 : Number(options.token);
      return Promise.resolve(page(big(index * 1000, 1000), index < 3 ? String(index + 1) : undefined));
    });
    renderScreen();
    expect(await screen.findByText("Showing 2,000 items")).toBeInTheDocument();
    expect(listPage).toHaveBeenCalledTimes(2);
    await userEvent.click(screen.getByRole("button", { name: "Load all" }));
    await vi.waitFor(() => { expect(listPage).toHaveBeenCalledTimes(4); });
    await vi.waitFor(() => { expect(screen.queryByText(/Showing .* items/)).toBeNull(); });
  });

  it("AC-21.2 Load all shows progress and Cancel stops loading more", async () => {
    let release: () => void = () => undefined;
    listPage.mockImplementation((_client, options) => {
      const index = options.token === undefined ? 0 : Number(options.token);
      const result = page(big(index * 1000, 1000), String(index + 1));
      // Pages from the third on wait for the test, so the loading state can be seen and cancelled.
      return index < 2 ? Promise.resolve(result) : new Promise((resolve) => { release = () => { resolve(result); }; });
    });
    renderScreen();
    await userEvent.click(await screen.findByRole("button", { name: "Load all" }));
    expect(await screen.findByText("Loaded 2,000 items")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    release();
    expect(await screen.findByText("Showing 3,000 items")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listPage).toHaveBeenCalledTimes(3);
  });

  it("AC-21.1 exactly 2,000 items show no banner", async () => {
    listPage.mockImplementation((_client, options) => Promise.resolve(page(big(options.token === undefined ? 0 : 1000, 1000), options.token === undefined ? "1" : undefined)));
    renderScreen();
    await screen.findAllByRole("row");
    await vi.waitFor(() => { expect(listPage).toHaveBeenCalledTimes(2); });
    expect(screen.queryByRole("button", { name: "Load all" })).toBeNull();
  });

  it("edge: a failure on page 2 keeps page 1 and offers a retry in the banner", async () => {
    listPage.mockImplementation((_client, options) =>
      options.token === undefined ? Promise.resolve(page(["one.txt"], "next")) : Promise.reject(new AppError("network", { retryable: true })),
    );
    renderScreen();
    expect(await screen.findByText(/Couldn’t load more items after 1/)).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /one\.txt/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("FR-30 and FR-23 in the screen", () => {
  it("AC-23.1 filters loaded items by name and AC-23.3 shows the empty result", async () => {
    listPage.mockResolvedValue(page(["alpha.txt", "beta.txt"]));
    renderScreen();
    await screen.findByRole("row", { name: /alpha/ });
    await userEvent.type(screen.getByRole("searchbox"), "bet");
    expect(screen.queryByRole("row", { name: /alpha/ })).toBeNull();
    await userEvent.clear(screen.getByRole("searchbox"));
    await userEvent.type(screen.getByRole("searchbox"), "nope");
    expect(screen.getByRole("heading", { name: "No results for “nope”" })).toBeInTheDocument();
    expect(listPage).toHaveBeenCalledTimes(1);
  });

  it("AC-30.2 a tap on a selected phone row toggles it and the count is announced", async () => {
    listPage.mockResolvedValue(page(["a.txt", "b.txt"]));
    renderScreen("compact");
    await screen.findByRole("row", { name: /a\.txt/ });
    useSelection.getState().set("a.txt");
    await userEvent.click(screen.getByRole("row", { name: /b\.txt/ }));
    expect(screen.getByRole("toolbar", { name: "Selection actions" })).toHaveTextContent("2 selected");
  });
});

describe("AC-30.3 actions that do not apply are disabled", () => {
  it("Download is disabled when a folder is selected", async () => {
    listPage.mockResolvedValue(page(["a.txt"], undefined, ["dir"]));
    renderScreen();
    await screen.findByRole("row", { name: /dir/ });
    useSelection.getState().selectAll(["dir/", "a.txt"]);
    const toolbar = await screen.findByRole("toolbar", { name: "Selection actions" });
    expect(within(toolbar).getByRole("button", { name: "Download" })).toBeDisabled();
  });
});

describe("FR-111 a read-only connection (S41, S42)", () => {
  const readOnly: ConnectionSummary = { ...connection, access: "readOnly" };

  it("AC-111.1 shows the reason and Use another key, and no New or FAB", async () => {
    listPage.mockResolvedValue(page(["a.txt"]));
    const onUseAnotherKey = vi.fn();
    const { container } = renderScreen("compact", { connection: readOnly, onUseAnotherKey });
    await screen.findByRole("row", { name: /a\.txt/ });
    const banner = container.querySelector<HTMLElement>('[data-component="ReadOnlyBanner"]');
    if (!banner) throw new Error("no banner");
    expect(within(banner).getByText("This key is read-only")).toBeInTheDocument();
    expect(within(banner).getByText(/You can browse, preview and download/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New" })).toBeNull();
    await userEvent.click(within(banner).getByRole("button", { name: "Use another key" }));
    expect(onUseAnotherKey).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("an ordinary connection has no banner", async () => {
    listPage.mockResolvedValue(page(["a.txt"]));
    const { container } = renderScreen();
    await screen.findByRole("row", { name: /a\.txt/ });
    expect(container.querySelector('[data-component="ReadOnlyBanner"]')).toBeNull();
    expect(screen.getByRole("button", { name: "New" })).toBeInTheDocument();
  });

  it("AC-111.2 the row menu disables Rename, Make a copy, Move and Move to trash with the reason, and keeps the rest", async () => {
    listPage.mockResolvedValue(page(["a.txt"]));
    renderScreen("compact", { connection: readOnly });
    await screen.findByRole("row", { name: /a\.txt/ });
    await userEvent.click(screen.getByRole("button", { name: "More actions for a.txt" }));
    const sheet = await screen.findByRole("dialog", { name: "a.txt" });
    for (const name of [/^Rename/, /^Make a copy/, /^Move…/, /^Move to trash/]) {
      const item = within(sheet).getByRole("button", { name });
      expect(item).toBeDisabled();
      expect(item).toHaveTextContent("This key is read-only");
    }
    for (const name of [/^Preview/, /^Download/, /^Share link/, /^Details/, /^Copy key/]) expect(within(sheet).getByRole("button", { name })).toBeEnabled();
  });

  it("AC-111.3 the selection bar drops Move and Move to trash, and keeps Download and Share link", async () => {
    listPage.mockResolvedValue(page(["a.txt"]));
    renderScreen("rail", { connection: readOnly });
    await screen.findByRole("row", { name: /a\.txt/ });
    useSelection.getState().selectAll(["a.txt"]);
    const toolbar = await screen.findByRole("toolbar", { name: "Selection actions" });
    expect(within(toolbar).getByRole("button", { name: "Download" })).toBeEnabled();
    expect(within(toolbar).getByRole("button", { name: "Share link" })).toBeEnabled();
    expect(within(toolbar).queryByRole("button", { name: /Move/ })).toBeNull();
    expect(within(toolbar).queryByRole("button", { name: /trash/i })).toBeNull();
  });

  it("an ordinary connection's selection bar has Move and Move to trash", async () => {
    listPage.mockResolvedValue(page(["a.txt"]));
    renderScreen("rail");
    await screen.findByRole("row", { name: /a\.txt/ });
    useSelection.getState().selectAll(["a.txt"]);
    const toolbar = await screen.findByRole("toolbar", { name: "Selection actions" });
    expect(within(toolbar).getByRole("button", { name: "Move" })).toBeEnabled();
    expect(within(toolbar).getByRole("button", { name: "Move to trash" })).toBeEnabled();
  });
});

describe("FR-23 search scope", () => {
  for (const layout of ["compact", "sidebar"] as const) {
    it(`AC-23.11 at ${layout} width one placeholder, with the Enter hint under the field only while it has focus`, async () => {
      listPage.mockResolvedValue(page(["top.txt"], undefined, ["docs"]));
      renderScreen(layout);
      await screen.findByRole("row", { name: /top\.txt/ });
      const pill = screen.getByRole("searchbox", { name: "Search in photos" });
      expect(pill).toHaveAttribute("placeholder", "Search in photos");
      expect(screen.queryByText("Press Enter for all of photos")).toBeNull();
      await userEvent.click(pill);
      expect(screen.getByText("Press Enter for all of photos")).toBeInTheDocument();
      expect(pill).toHaveAccessibleDescription("Press Enter for all of photos");
      // Said once: not above the matches, and not in the empty state.
      await userEvent.type(pill, "zzz");
      expect(screen.getAllByText(/Press Enter/)).toHaveLength(1);
      await userEvent.tab();
      expect(screen.queryByText(/Press Enter/)).toBeNull();
    });
  }

  const object = (key: string) => ({ key, size: 1, etag: "e" });
  const bucketHolds = (...keys: string[]) => {
    scans.mockImplementation(async function* () {
      await Promise.resolve();
      yield keys.map(object);
    });
  };
  const results = () => screen.queryByRole("grid", { name: "Matches in all of photos" });
  // Long enough for anything a key press might have scheduled.
  const rest = () => new Promise((resolve) => setTimeout(resolve, 600));
  const open = async () => {
    listPage.mockResolvedValue(page(["top.txt"], undefined, ["docs"]));
    renderScreen();
    await screen.findByRole("row", { name: /top\.txt/ });
    return screen.getByRole("searchbox");
  };

  it("AC-23.7 typing filters the folder and reads nothing; Enter searches all of the bucket", async () => {
    bucketHolds("top.txt", "docs/report.txt");
    const pill = await open();
    await userEvent.type(pill, "report");
    await rest();
    expect(scans).not.toHaveBeenCalled();
    expect(results()).toBeNull();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByRole("row", { name: /report\.txt/ })).toHaveTextContent("In photos/docs");
    expect(scans).toHaveBeenCalledTimes(1);
  });

  it("AC-23.12 a folder with no placeholder object is a result, and opening it navigates into it", async () => {
    bucketHolds("holiday-2026/beach.jpg");
    const pill = await open();
    await userEvent.type(pill, "holiday{Enter}");
    const folder = await screen.findByRole("row", { name: /holiday-2026/ });
    expect(folder).toHaveTextContent("In photos");
    // A tap opens on a phone.
    await userEvent.click(folder);
    // No router is mounted here, so wouter writes the path; the shell's hash router is covered end to end.
    await waitFor(() => { expect(window.location.pathname).toBe("/files/holiday-2026"); });
    expect(pill).toHaveValue("");
    window.history.replaceState(null, "", "/");
  });

  it("AC-23.7 new input cancels the scan under way and goes back to the folder", async () => {
    const signals: AbortSignal[] = [];
    scans.mockImplementation(async function* (signal) {
      signals.push(signal);
      await new Promise((resolve) => { signal.addEventListener("abort", resolve); });
      yield [object("docs/late.txt")];
    });
    const pill = await open();
    await userEvent.type(pill, "to{Enter}");
    await waitFor(() => { expect(signals).toHaveLength(1); });
    await userEvent.type(pill, "p");
    expect(signals[0]?.aborted).toBe(true);
    expect(results()).toBeNull();
    expect(screen.getByRole("row", { name: /top\.txt/ })).toBeInTheDocument();
  });

  it("AC-23.7 typing reads nothing while no listing is cached, however small the bucket is known to be", async () => {
    bucketHolds("docs/report.txt");
    noteCount(scopeOf(connection), 10);
    await userEvent.type(await open(), "report");
    await rest();
    expect(scans).not.toHaveBeenCalled();
    expect(results()).toBeNull();
  });

  it("AC-23.8 a listing of 5,000 objects or more waits for Enter, also when cached", async () => {
    scans.mockImplementation(async function* () {
      await Promise.resolve();
      yield Array.from({ length: 5000 }, (_, index) => object(`docs/report-${index.toString()}.txt`));
    });
    const pill = await open();
    await userEvent.type(pill, "report{Enter}");
    await screen.findByRole("grid", { name: "Matches in all of photos" });
    await userEvent.type(pill, "-1");
    await rest();
    expect(results()).toBeNull();
    expect(scans).toHaveBeenCalledTimes(1);
  });

  it("AC-23.8 with the listing cached, every keystroke filters the results at once and the folder never comes back between", async () => {
    bucketHolds("docs/report.txt", "docs/readme.txt");
    const pill = await open();
    await userEvent.type(pill, "re{Enter}");
    await screen.findByRole("row", { name: /readme\.txt/ });
    // Every node put into the page from here on: a folder list drawn for a single commit would be among them.
    const drawn: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          for (const grid of [node, ...node.querySelectorAll('[role="grid"]')]) {
            if (grid.getAttribute("role") === "grid") drawn.push(grid.getAttribute("aria-label") ?? "");
          }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    await userEvent.type(pill, "port");
    // No wait: the results follow the key press.
    expect(screen.getByRole("row", { name: /report\.txt/ })).toBeInTheDocument();
    expect(screen.queryByRole("row", { name: /readme\.txt/ })).toBeNull();
    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}{Backspace}");
    expect(screen.getByRole("row", { name: /readme\.txt/ })).toBeInTheDocument();
    observer.disconnect();
    expect(drawn.filter((label) => label !== "Matches in all of photos")).toEqual([]);
    expect(scans).toHaveBeenCalledTimes(1);
  });

  it("AC-23.8 Back to this folder holds while typing goes on, until the pill is cleared", async () => {
    bucketHolds("docs/report.txt");
    const pill = await open();
    await userEvent.type(pill, "rep{Enter}");
    await screen.findByRole("row", { name: /report\.txt/ });
    await userEvent.click(screen.getByRole("button", { name: "Back to this folder" }));
    await userEvent.type(pill, "ort");
    await rest();
    expect(results()).toBeNull();
    await userEvent.clear(pill);
    await userEvent.type(pill, "rep");
    expect(results()).not.toBeNull();
  });

  it("AC-23.9 a listing older than five minutes answers as the person types and is read again only when asked", async () => {
    bucketHolds("docs/report.txt");
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const pill = await open();
    await userEvent.type(pill, "report{Enter}");
    await screen.findByRole("row", { name: /report\.txt/ });
    await userEvent.clear(pill);

    let answer: () => void = () => undefined;
    scans.mockImplementation(async function* () {
      await new Promise<void>((resolve) => { answer = resolve; });
      yield [object("docs/report.txt"), object("docs/report-new.txt")];
    });
    clock.mockReturnValue(1_000_000 + LISTING_TTL_MS + 1);
    await userEvent.type(pill, "report");
    // The cached names show, and typing asks the bucket for nothing, however old they are.
    expect(screen.getByRole("row", { name: /report\.txt/ })).toBeInTheDocument();
    await rest();
    expect(scans).toHaveBeenCalledTimes(1);
    await userEvent.type(pill, "{Enter}");
    await waitFor(() => { expect(scans).toHaveBeenCalledTimes(2); });
    expect(screen.getByRole("row", { name: /report\.txt/ })).toBeInTheDocument();
    // Typing on does not restart it.
    await userEvent.type(pill, "{Backspace}t");
    expect(scans).toHaveBeenCalledTimes(2);
    answer();
    expect(await screen.findByRole("row", { name: /report-new\.txt/ })).toBeInTheDocument();
    clock.mockRestore();
  });

  it("AC-23.13 results say how old they are, and Refresh reads the bucket again while they stay on screen", async () => {
    bucketHolds("docs/report.txt");
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const pill = await open();
    await userEvent.type(pill, "report{Enter}");
    await screen.findByRole("row", { name: /report\.txt/ });
    expect(screen.getByText("Updated just now")).toBeInTheDocument();
    clock.mockReturnValue(1_000_000 + 3 * 60_000 + 1);
    await userEvent.type(pill, "{Backspace}t");
    expect(screen.getByText("Updated 3 min ago")).toBeInTheDocument();
    let answer: () => void = () => undefined;
    scans.mockImplementation(async function* () {
      await new Promise<void>((resolve) => { answer = resolve; });
      yield [object("docs/report.txt"), object("docs/report-new.txt")];
    });
    await userEvent.click(screen.getByRole("button", { name: "Refresh results" }));
    await waitFor(() => { expect(scans).toHaveBeenCalledTimes(2); });
    expect(screen.getByRole("row", { name: /report\.txt/ })).toBeInTheDocument();
    answer();
    expect(await screen.findByRole("row", { name: /report-new\.txt/ })).toBeInTheDocument();
    expect(screen.getByText("Updated just now")).toBeInTheDocument();
    clock.mockRestore();
  });

  it("AC-23.14 a result that is gone from the bucket leaves the list with a notice instead of opening", async () => {
    bucketHolds("docs/report.txt", "docs/report-old.txt");
    const notify = vi.fn();
    listPage.mockResolvedValue(page(["top.txt"]));
    renderScreen("compact", { notify });
    await screen.findByRole("row", { name: /top\.txt/ });
    await userEvent.type(screen.getByRole("searchbox"), "report{Enter}");
    head.mockRejectedValueOnce(new AppError("noSuchKey", { retryable: false }));
    await userEvent.click(await screen.findByRole("row", { name: /report-old\.txt/ }));
    await waitFor(() => { expect(screen.queryByRole("row", { name: /report-old\.txt/ })).toBeNull(); });
    // The notice names the file and nothing else: no folder, bucket, server or error text.
    expect(notify.mock.calls).toEqual([["report-old.txt is no longer in the bucket. It was removed from the results."]]);
    expect(window.location.hash).not.toContain("preview");
    // One that is still there opens.
    head.mockResolvedValueOnce({ contentType: "" });
    await userEvent.click(screen.getByRole("row", { name: /report\.txt/ }));
    await waitFor(() => { expect(window.location.hash).toContain("preview=docs%2Freport.txt"); });
  });

  const readsAhead = () => prefetch.mock.calls.length;
  it("AC-23.15 focusing the field reads ahead for a bucket known to be small, again after a change but never by itself", async () => {
    // A flat root listed to its end is a counted bucket.
    listPage.mockResolvedValue(page(["top.txt"]));
    renderScreen();
    await screen.findByRole("row", { name: /top\.txt/ });
    expect(readsAhead()).toBe(0);
    const pill = screen.getByRole("searchbox");
    await userEvent.click(pill);
    await waitFor(() => { expect(readsAhead()).toBe(1); });
    // Coffer changed the bucket: nothing is read until the field is focused again.
    bucketChanged("photos");
    await userEvent.type(pill, "to");
    await rest();
    expect(readsAhead()).toBe(1);
    await userEvent.tab();
    await userEvent.click(pill);
    await waitFor(() => { expect(readsAhead()).toBe(2); });
  });

  for (const [name, setUp] of [["unknown", () => undefined], ["5,000 or more", () => { noteCount(scopeOf(connection), 5000); }]] as const) {
    it(`AC-23.15 focusing the field reads nothing while the count is ${name}`, async () => {
      setUp();
      await userEvent.click(await open());
      await rest();
      expect(readsAhead()).toBe(0);
    });
  }

  it("AC-23.15 focusing the field reads nothing while the listing is cached", async () => {
    bucketHolds("docs/report.txt");
    noteCount(scopeOf(connection), 1);
    const pill = await open();
    keepListing(scopeOf(connection), "photos", { objects: [object("docs/report.txt")], capped: false }, changesTo("photos"));
    await userEvent.click(pill);
    await rest();
    expect(readsAhead()).toBe(0);
  });

  it("AC-23.9 the next search reuses the listing until Coffer changes the bucket", async () => {
    bucketHolds("docs/report.txt", "docs/notes.txt");
    const pill = await open();
    await userEvent.type(pill, "report{Enter}");
    await screen.findByRole("row", { name: /report\.txt/ });
    await userEvent.clear(pill);
    await userEvent.type(pill, "notes{Enter}");
    await screen.findByRole("row", { name: /notes\.txt/ });
    expect(scans).toHaveBeenCalledTimes(1);
    bucketChanged("photos");
    await userEvent.clear(pill);
    await userEvent.type(pill, "report{Enter}");
    await screen.findByRole("row", { name: /report\.txt/ });
    await waitFor(() => { expect(scans).toHaveBeenCalledTimes(2); });
  });
});

// The bar is a lazy chunk: on a fresh screen the list can show, and take "/", before the pill is there.
describe("AC-26.4 the search is asked for before the pill is on screen", () => {
  it("focuses the pill when the bar mounts", () => {
    useFilesChrome.getState().requestSearchFocus();
    render(
      <LayoutContext value="sidebar">
        <FilesAppBar />
      </LayoutContext>,
    );
    expect(screen.getByRole("searchbox")).toHaveFocus();
  });

  it("forgets a request when the Files screen is left", () => {
    useFilesChrome.getState().requestSearchFocus();
    useFilesChrome.getState().deactivate();
    render(
      <LayoutContext value="sidebar">
        <FilesAppBar />
      </LayoutContext>,
    );
    expect(screen.getByRole("searchbox")).not.toHaveFocus();
  });
});
