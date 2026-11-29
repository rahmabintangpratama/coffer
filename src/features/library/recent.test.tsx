import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "fake-indexeddb/auto";
import { deleteDB } from "idb";
import { axe } from "jest-axe";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadCopyGroups } from "@/lib/i18n";
import { closeSharedDb, DB_NAME, unsealDbForTests } from "@/lib/storage/db";
import { listRecent, recordRecent } from "@/lib/storage/library";
import type { ConnectionSummary } from "@/lib/types";
import { RecentScreen } from "./RecentScreen";
import { RecentSection } from "./RecentSection";

// FR-24 and FR-81: five on Home, the rest on their own page, and ways to take entries out.
const connection: ConnectionSummary = {
  id: "c1", name: "n", providerId: "custom", fields: {}, endpoint: "https://s3.example.test", region: "us-east-1",
  addressingStyle: "path", bucket: "photos", access: "readWrite", createdAt: "2026-01-01T00:00:00.000Z",
};
const notify = vi.fn<(message: string, action?: { label: string; run: () => void }) => void>();
const shown = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);
const opened = async (count: number) => {
  for (let index = 1; index <= count; index += 1) {
    await recordRecent({ connectionId: "c1", bucket: "photos", key: `f${index.toString()}.txt`, name: `f${index.toString()}.txt`, fileKind: "code" }, new Date(Date.UTC(2026, 0, 1, 0, index)));
  }
};
const names = () => within(screen.getByRole("list", { name: "Recent files" })).getAllByRole("link").map((link) => link.querySelector("[title]")?.textContent);

beforeAll(async () => { await loadCopyGroups("home"); });
beforeEach(async () => {
  notify.mockReset();
  unsealDbForTests();
  await closeSharedDb();
  await deleteDB(DB_NAME);
});

describe("AC-24.2 Home", () => {
  it("shows the five most recent and Show all", async () => {
    await opened(7);
    const { container } = shown(<RecentSection connection={connection} notify={notify} />);
    await screen.findByRole("list", { name: "Recent files" });
    expect(names()).toEqual(["f7.txt", "f6.txt", "f5.txt", "f4.txt", "f3.txt"]);
    expect(screen.getByRole("link", { name: "Show all" })).toHaveAttribute("href", "#/recent");
    expect(await axe(container)).toHaveNoViolations();
  });

  it("offers no Show all for five or fewer", async () => {
    await opened(5);
    shown(<RecentSection connection={connection} notify={notify} />);
    await screen.findByRole("list", { name: "Recent files" });
    expect(screen.queryByRole("link", { name: "Show all" })).toBeNull();
  });
});

describe("AC-81.4 to AC-81.6 the Recent page", () => {
  it("lists all of them", async () => {
    await opened(7);
    shown(<RecentScreen connection={connection} notify={notify} />);
    expect(screen.getByRole("heading", { level: 1, name: "Recent files" })).toBeInTheDocument();
    await screen.findByRole("list", { name: "Recent files" });
    expect(names()).toHaveLength(7);
  });

  it("removes one entry and leaves focus on the page", async () => {
    await opened(2);
    shown(<RecentScreen connection={connection} notify={notify} />);
    await userEvent.click(await screen.findByRole("button", { name: /^Remove .*f2\.txt.* from recent files$/ }));
    await waitFor(() => { expect(names()).toEqual(["f1.txt"]); });
    expect(screen.getByRole("heading", { level: 1, name: "Recent files" })).toHaveFocus();
  });

  it("clears the list, and Undo in the notice brings it back", async () => {
    await opened(3);
    shown(<RecentScreen connection={connection} notify={notify} />);
    await userEvent.click(await screen.findByRole("button", { name: "Clear recent" }));
    expect(await screen.findByRole("heading", { name: "No recent files" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Files" })).toHaveAttribute("href", "#/files");
    const [message, action] = notify.mock.calls.at(-1) ?? [];
    expect([message, action?.label]).toEqual(["Recent files cleared", "Undo"]);
    action?.run();
    await waitFor(() => { expect(names()).toEqual(["f3.txt", "f2.txt", "f1.txt"]); });
    expect(await listRecent("c1", "photos")).toHaveLength(3);
  });
});
