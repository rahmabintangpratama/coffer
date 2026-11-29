import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadCopyGroups } from "@/lib/i18n";
import { vault } from "@/lib/storage/vault";
import type { ConnectionSummary } from "@/lib/types";
import { finishEdit } from "./finish-edit";
import { useSession } from "./session";
import { useToasts } from "./toast";

// AC-11.6 and AC-9.5: an edit that finishes after a lock. The save can take seconds (the old connection's uploads are
// aborted at the provider), so a lock can arrive in between.
const before: ConnectionSummary = {
  id: "old", name: "Docs", providerId: "custom", fields: {}, endpoint: "http://127.0.0.1:9000", region: "us-east-1",
  addressingStyle: "path", bucket: "docs", access: "readWrite", createdAt: "2026-11-22T00:00:00.000Z",
};
const next: ConnectionSummary = { ...before, id: "new", bucket: "other" };

beforeAll(async () => { await loadCopyGroups("conn"); });
beforeEach(() => {
  vi.spyOn(vault, "saved").mockResolvedValue([next]);
  useSession.setState({ connection: before, saved: [before], locked: null, editing: before });
  useToasts.setState({ toasts: [] });
});

describe("finishing an edit", () => {
  it("opens the edited connection and says it was saved", async () => {
    await finishEdit(before, { connection: next, oldRemoved: true });
    expect(useSession.getState()).toMatchObject({ connection: next, saved: [next], locked: null, editing: null });
    expect(useToasts.getState().toasts).toHaveLength(1);
  });

  it("stays locked when a lock arrived first, with the edited connection as the one to open and no notice", async () => {
    useSession.getState().lock({ reason: "auto", minutes: 15 });
    await finishEdit(before, { connection: next, oldRemoved: true });
    expect(useSession.getState().locked).toEqual({ reason: "auto", minutes: 15 });
    expect(useSession.getState().connection).toEqual(next);
    expect(useToasts.getState().toasts).toEqual([]);
  });
});
