import "fake-indexeddb/auto";
import { deleteDB } from "idb";
import { beforeEach, describe, expect, it } from "vitest";
import { purgeConnectionData } from "./connection-data";
import { closeSharedDb, DB_NAME, sharedDb, unsealDbForTests } from "./db";
import { addStars, carryLibrary, clearRecent, followStars, listRecent, listStarred, RECENT_LIMIT, recordRecent, removeRecent, removeStars, restoreRecent } from "./library";

beforeEach(async () => {
  unsealDbForTests();
  await closeSharedDb();
  await deleteDB(DB_NAME);
});

const star = (key: string, connectionId = "c1", bucket = "b") => ({ connectionId, bucket, key, kind: key.endsWith("/") ? ("folder" as const) : ("file" as const) });
const keys = async (connectionId = "c1", bucket = "b") => (await listStarred(connectionId, bucket)).map((item) => item.key).sort();

describe("FR-80 starred", () => {
  it("AC-80.1 adds and removes stars for one connection and bucket only", async () => {
    await addStars([star("a.txt"), star("docs/"), star("x.txt", "c2"), star("y.txt", "c1", "other")]);
    expect(await keys()).toEqual(["a.txt", "docs/"]);
    await removeStars("c1", "b", ["a.txt"]);
    expect(await keys()).toEqual(["docs/"]);
    expect(await keys("c2")).toEqual(["x.txt"]);
  });

  it("AC-80.2 a star follows a rename and a folder move, and goes with a trash", async () => {
    await addStars([star("a.txt"), star("docs/"), star("docs/inner.txt"), star("docsx.txt")]);
    await followStars("c1", "b", "a.txt", "renamed.txt");
    await followStars("c1", "b", "docs/", "archive/docs/");
    expect(await keys()).toEqual(["archive/docs/", "archive/docs/inner.txt", "docsx.txt", "renamed.txt"]);
    await followStars("c1", "b", "archive/docs/", null);
    expect(await keys()).toEqual(["docsx.txt", "renamed.txt"]);
  });
});

describe("FR-81 recent", () => {
  it("AC-81.1 records opens newest first, once per key", async () => {
    await recordRecent({ connectionId: "c1", bucket: "b", key: "a.txt", name: "a.txt", fileKind: "code" }, new Date("2026-01-01T00:00:00Z"));
    await recordRecent({ connectionId: "c1", bucket: "b", key: "b.png", name: "b.png", fileKind: "image" }, new Date("2026-01-02T00:00:00Z"));
    await recordRecent({ connectionId: "c1", bucket: "b", key: "a.txt", name: "a.txt", fileKind: "code" }, new Date("2026-01-03T00:00:00Z"));
    expect((await listRecent("c1", "b")).map((item) => item.key)).toEqual(["a.txt", "b.png"]);
  });

  it(`keeps the ${RECENT_LIMIT.toString()} latest per connection and can be cleared`, async () => {
    for (let index = 0; index < RECENT_LIMIT + 3; index += 1) {
      await recordRecent({ connectionId: "c1", bucket: "b", key: `f${index.toString()}`, name: `f${index.toString()}`, fileKind: "unknown" }, new Date(Date.UTC(2026, 0, 1, 0, index)));
    }
    const list = await listRecent("c1", "b");
    expect(list).toHaveLength(RECENT_LIMIT);
    expect(list[0]?.key).toBe(`f${(RECENT_LIMIT + 2).toString()}`);
    expect(list.some((item) => item.key === "f0")).toBe(false);
    await clearRecent("c1", "b");
    expect(await listRecent("c1", "b")).toEqual([]);
  });
});

describe("AC-11.6 carrying Starred and Recent to an edited connection", () => {
  it("copies the rows of the bucket under the start folder, and counts without writing", async () => {
    await addStars([star("docs/a.txt"), star("other/b.txt"), star("docs/c.txt", "c1", "elsewhere")]);
    await recordRecent({ connectionId: "c1", bucket: "b", key: "docs/a.txt", name: "a.txt", fileKind: "code" });
    await expect(carryLibrary("c1", "b", "docs/")).resolves.toEqual({ starred: 1, recent: 1 });
    expect(await keys("c2")).toEqual([]);
    await carryLibrary("c1", "b", "docs/", "c2");
    expect(await keys("c2")).toEqual(["docs/a.txt"]);
    expect((await listRecent("c2", "b")).map((item) => item.key)).toEqual(["docs/a.txt"]);
    expect(await keys("c1")).toEqual(["docs/a.txt", "other/b.txt"]);
  });
});

describe("AC-81.5 to AC-81.7 clearing, removing and the cap", () => {
  const row = (index: number) => ({ connectionId: "c1", bucket: "b", key: `f${index.toString()}`, name: `f${index.toString()}`, fileKind: "unknown" as const });
  const when = (index: number) => new Date(Date.UTC(2026, 0, 1, 0, index));
  const stored = async () => (await sharedDb()).count("recent");

  it("keeps no more than 50 when writing", async () => {
    for (let index = 0; index < RECENT_LIMIT + 10; index += 1) await recordRecent(row(index), when(index));
    expect(await stored()).toBe(RECENT_LIMIT);
  });

  it("returns no more than 50 when reading, whatever was stored", async () => {
    // Rows that did not come through recordRecent (an older build, or an edit that carried two lists together).
    const db = await sharedDb();
    for (let index = 0; index < RECENT_LIMIT + 10; index += 1) await db.put("recent", { ...row(index), openedAt: when(index).toISOString() });
    const listed = await listRecent("c1", "b");
    expect(listed).toHaveLength(RECENT_LIMIT);
    expect(listed[0]?.key).toBe("f59");
    expect(listed.at(-1)?.key).toBe("f10");
  });

  it("removes one entry and hands it back", async () => {
    await recordRecent(row(1), when(1));
    await recordRecent(row(2), when(2));
    expect((await removeRecent("c1", "b", ["f1", "missing"])).map((item) => item.key)).toEqual(["f1"]);
    expect((await listRecent("c1", "b")).map((item) => item.key)).toEqual(["f2"]);
  });

  it("clears one bucket and Undo puts the same entries back with their times, still within the cap", async () => {
    await recordRecent(row(1), when(1));
    await recordRecent(row(2), when(2));
    await recordRecent({ ...row(3), bucket: "other" }, when(3));
    const cleared = await clearRecent("c1", "b");
    expect(await listRecent("c1", "b")).toEqual([]);
    expect(await listRecent("c1", "other")).toHaveLength(1);
    await recordRecent(row(4), when(4));
    await restoreRecent(cleared);
    expect((await listRecent("c1", "b")).map((item) => [item.key, item.openedAt])).toEqual([["f4", when(4).toISOString()], ["f2", when(2).toISOString()], ["f1", when(1).toISOString()]]);
    await restoreRecent({ ...cleared, items: Array.from({ length: RECENT_LIMIT + 5 }, (_, index) => ({ ...row(100 + index), openedAt: when(100 + index).toISOString() })) });
    expect(await stored()).toBe(RECENT_LIMIT);
  });
});

describe("AC-81.8 what Undo cannot bring back", () => {
  const row = (key: string, connectionId = "c1") => ({ connectionId, bucket: "b", key, name: key, fileKind: "unknown" as const });
  const rows = async () => {
    const db = await sharedDb();
    return [...(await db.getAll("recent")), ...(await db.getAll("starred"))].map((item) => `${item.connectionId}/${item.key}`).sort();
  };

  it("does nothing after a later clear, from this tab or another", async () => {
    await recordRecent(row("old.txt"));
    const first = await clearRecent("c1", "b");
    await recordRecent(row("new.txt"));
    await clearRecent("c1", "b");
    await restoreRecent(first);
    expect(await rows()).toEqual([]);
  });

  it("does nothing once the connection was removed, also after another tab cleared again", async () => {
    await recordRecent(row("old.txt"));
    const cleared = await clearRecent("c1", "b");
    await recordRecent(row("kept.txt", "c2"));
    await purgeConnectionData("c1");
    await restoreRecent(cleared);
    expect(await rows()).toEqual(["c2/kept.txt"]);
    await clearRecent("c1", "b");
    await restoreRecent(cleared);
    expect(await rows()).toEqual(["c2/kept.txt"]);
  });

  it("does nothing in an empty database, as after Forget this device", async () => {
    await recordRecent(row("old.txt"));
    const cleared = await clearRecent("c1", "b");
    await closeSharedDb();
    await deleteDB(DB_NAME);
    await restoreRecent(cleared);
    expect(await rows()).toEqual([]);
  });

  it("leaves a mark with the id and a random token only, and a removal takes it", async () => {
    await recordRecent(row("secret-name.txt"));
    await clearRecent("c1", "b");
    await recordRecent(row("secret-name.txt", "c2"));
    const { token } = await clearRecent("c2", "b");
    await purgeConnectionData("c1");
    expect(await (await sharedDb()).getAll("meta")).toEqual([{ key: "recent-cleared:c2", value: token }]);
  });
});
