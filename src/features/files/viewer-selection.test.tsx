import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LayoutContext, type LayoutMode } from "@/components/layout";
import type { ListPage } from "@/lib/s3/list";
import type { ConnectionSummary } from "@/lib/types";
import { FilesScreen } from "./FilesScreen";
import { useSelection } from "./selection";

// AC-50.8, C-72: the selection follows the file last shown in the viewer.
const listPage = vi.fn<() => Promise<ListPage>>();
vi.mock("./client", () => ({ getClient: () => Promise.resolve({}) }));
vi.mock("@/lib/s3", () => ({ listPage: () => listPage(), headObject: vi.fn(), presignDownload: vi.fn() }));
// The viewer itself is tested on its own; here it only steps, closes and says which file it showed last.
vi.mock("@/features/preview", () => ({
  Preview: function Viewer({ index, onClose, onClosed, onStep }: { index: number; onClose: () => void; onClosed: (index: number) => void; onStep: (delta: 1 | -1) => void }) {
    const closed = useRef({ index, onClosed });
    useEffect(() => { closed.current = { index, onClosed }; });
    useEffect(() => () => { closed.current.onClosed(closed.current.index); }, []);
    return (
      <div role="dialog" aria-label="viewer">
        <button type="button" onClick={() => { onStep(1); }}>next file</button>
        <button type="button" onClick={onClose}>close viewer</button>
      </div>
    );
  },
}));

const connection: ConnectionSummary = {
  id: "c1", name: "n", providerId: "custom", fields: {}, endpoint: "https://s3.example.test", region: "us-east-1",
  addressingStyle: "path", bucket: "photos", access: "readWrite", createdAt: "2026-01-01T00:00:00.000Z",
};
const settings = { view: "list", sort: { by: "name", dir: "asc" }, density: "comfortable", showHiddenFiles: false, confirmTrash: false } as const;
const files = (names: string[]): ListPage => ({
  folders: [],
  files: names.map((name) => ({ kind: "file", key: name, name, size: 1, lastModified: "2026-01-02T03:04:05Z", etag: "e", contentType: "", fileKind: "unknown" })),
  count: names.length,
});
const selected = () => [...useSelection.getState().keys].sort();

async function shown(layout: LayoutMode) {
  listPage.mockResolvedValue(files(["a.txt", "b.txt", "c.txt"]));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LayoutContext value={layout}>
        <FilesScreen connection={connection} settings={settings} onSettings={vi.fn()} notify={vi.fn()} onUseAnotherKey={vi.fn()} />
      </LayoutContext>
    </QueryClientProvider>,
  );
  return screen.findByRole("row", { name: /a\.txt/ });
}
const closeAfterNext = async () => {
  await userEvent.click(await screen.findByRole("button", { name: "next file" }));
  await userEvent.click(screen.getByRole("button", { name: "close viewer" }));
  await waitFor(() => { expect(screen.queryByRole("dialog", { name: "viewer" })).toBeNull(); });
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn(); });
  vi.stubGlobal("scrollTo", vi.fn());
  window.location.hash = "#/files";
});
afterEach(() => {
  vi.unstubAllGlobals();
  useSelection.getState().clear();
  window.history.replaceState(null, "", "/");
});

describe("AC-50.8 selection after the viewer", () => {
  it("moves to the file shown last, from the one that opened the viewer", async () => {
    await userEvent.dblClick(await shown("sidebar"));
    expect(selected()).toEqual(["a.txt"]);
    await closeAfterNext();
    await waitFor(() => { expect(selected()).toEqual(["b.txt"]); });
    expect(screen.getByRole("row", { name: /b\.txt/ })).toHaveAttribute("aria-selected", "true");
  });

  it("selects it when the viewer was opened with nothing selected", async () => {
    (await shown("rail")).focus();
    await userEvent.keyboard("{Enter}");
    await closeAfterNext();
    await waitFor(() => { expect(selected()).toEqual(["b.txt"]); });
  });

  it("leaves a selection of several as it was", async () => {
    (await shown("sidebar")).focus();
    useSelection.getState().selectAll(["a.txt", "c.txt"]);
    await userEvent.keyboard("{Enter}");
    await closeAfterNext();
    expect(selected()).toEqual(["a.txt", "c.txt"]);
  });

  it("selects nothing on a phone, where a selection turns taps into toggles", async () => {
    await userEvent.click(await shown("compact"));
    await closeAfterNext();
    expect(selected()).toEqual([]);
  });
});
