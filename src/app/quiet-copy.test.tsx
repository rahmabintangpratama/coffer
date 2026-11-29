import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import "fake-indexeddb/auto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LayoutContext } from "@/components/layout";
import { HomeScreen } from "@/features/files/HomeScreen";
import { StarredScreen } from "@/features/library";
import { StorageScreen } from "@/features/storage";
import { loadCopyGroups } from "@/lib/i18n";
import { clearInventory, noteCount, scopeOf } from "@/lib/s3/inventory";
import { addStars, recordRecent } from "@/lib/storage/library";
import type { ConnectionSummary } from "@/lib/types";

// C-69: no captions that repeat what Security already says, and no estimate without a known count.
vi.mock("@/lib/s3", () => ({ clientFor: () => ({}), existingKeys: () => Promise.resolve(new Set(["a.txt"])), listUnder: vi.fn() }));
const connection: ConnectionSummary = {
  id: "quiet", name: "n", providerId: "custom", fields: {}, endpoint: "https://s3.example.test", region: "us-east-1",
  addressingStyle: "path", bucket: "photos", access: "readWrite", createdAt: "2026-01-01T00:00:00.000Z",
};
const shown = (node: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LayoutContext value="sidebar">{node}</LayoutContext>
    </QueryClientProvider>,
  );

beforeAll(async () => { await loadCopyGroups("home", "star", "stor", "files", "dlg", "upl", "conf"); });
beforeEach(() => { clearInventory(); });

describe("quieter pages", () => {
  it("Home shows recent files without a caption", async () => {
    await recordRecent({ connectionId: "quiet", bucket: "photos", key: "a.txt", name: "a.txt", fileKind: "code" });
    const { container } = shown(<HomeScreen connection={connection} notify={vi.fn()} />);
    await screen.findByRole("heading", { name: "Recent files" });
    expect(container.textContent).not.toMatch(/Saved in this browser/);
  });

  it("Starred has no caption", async () => {
    await addStars([{ connectionId: "quiet", bucket: "photos", key: "a.txt", kind: "file" }]);
    const { container } = shown(<StarredScreen connection={connection} notify={vi.fn()} />);
    await screen.findByRole("list", { name: "Starred items" });
    expect(container.textContent).not.toMatch(/Saved in this browser|aren’t stored/);
  });

  it("nor does its empty state say where stars are kept", async () => {
    const { container } = shown(<StarredScreen connection={{ ...connection, id: "nothing-starred" }} notify={vi.fn()} />);
    await screen.findByRole("heading", { name: "Nothing starred yet" });
    expect(container.textContent).not.toMatch(/this browser/);
  });

  it("AC-90.1 Storage estimates requests only when the object count is known", () => {
    const first = shown(<StorageScreen connection={connection} />);
    expect(first.container.textContent).not.toMatch(/requests? per|About \d/);
    first.unmount();
    noteCount(scopeOf(connection), 4200);
    shown(<StorageScreen connection={connection} />);
    expect(screen.getByText("About 5 requests, based on the last count of 4,200 objects.")).toBeInTheDocument();
  });
});
