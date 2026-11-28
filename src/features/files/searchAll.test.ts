import { describe, expect, it } from "vitest";
import { matchingItems, searchable } from "./searchAll";

const objects = (keys: string[]) => keys.map((key) => ({ key, size: 3, etag: "e", lastModified: "2026-01-02T03:04:05.000Z" }));

describe("AC-23.6 search all of the bucket", () => {
  it("takes keys under the root and leaves out hidden names and the trash unless hidden files are shown", () => {
    expect(searchable("r/docs/a.pdf", "r/", false)).toBe(true);
    expect(searchable("other/a.pdf", "r/", false)).toBe(false);
    expect(searchable("r/", "r/", false)).toBe(false);
    expect(searchable("r/.coffer-trash/20261128T000000Z-abc123/a.pdf", "r/", false)).toBe(false);
    expect(searchable("r/docs/.env", "r/", false)).toBe(false);
    expect(searchable("r/.coffer-trash/20261128T000000Z-abc123/a.pdf", "r/", true)).toBe(true);
  });

  it("matches the last segment only, case-insensitive, folders first, files with size and date", () => {
    const found = matchingItems(objects(["a/report.PDF", "pdf-folder/notes.txt", "x/pdfs/", "b/c/summary.pdf"]), "", " pdf ", false);
    expect(found.map((item) => [item.kind, item.key, item.name])).toEqual([["folder", "pdf-folder/", "pdf-folder"], ["folder", "x/pdfs/", "pdfs"], ["file", "a/report.PDF", "report.PDF"], ["file", "b/c/summary.pdf", "summary.pdf"]]);
    expect(found[2]).toMatchObject({ size: 3, lastModified: "2026-01-02T03:04:05.000Z", fileKind: "pdf" });
    expect(matchingItems(objects(["a.txt"]), "", "", false)).toEqual([]);
  });

  const found = (keys: string[], query: string, root = "", showHidden = false) => matchingItems(objects(keys), root, query, showHidden).map((item) => `${item.kind} ${item.key}`);

  it("AC-23.12 finds a folder that exists only as a key prefix, at any depth, once", () => {
    expect(found(["holiday-2026/a.jpg", "holiday-2026/b.jpg", "x/y/old-holiday/c/d.jpg"], "holiday")).toEqual(["folder holiday-2026/", "folder x/y/old-holiday/"]);
  });

  it("AC-23.12 shows one row for a folder that also has a placeholder object, before or after its contents", () => {
    expect(found(["holiday/", "holiday/a.jpg"], "holiday")).toEqual(["folder holiday/"]);
    expect(found(["a/holiday/b.jpg", "a/holiday/"], "holiday")).toEqual(["folder a/holiday/"]);
  });

  it("AC-23.12 derives folders below the connection root only", () => {
    expect(found(["photos/trip/photos-1/a.jpg"], "photos", "photos/")).toEqual(["folder photos/trip/photos-1/"]);
    expect(found(["other/photos/a.jpg"], "photos", "photos/")).toEqual([]);
  });

  it("AC-23.12 leaves hidden folders out unless hidden files are shown, and keeps the folder above a hidden file", () => {
    expect(found([".git/objects/ab", "repo/.cache/x"], "objects")).toEqual([]);
    expect(found(["repo/.cache/x"], "cache")).toEqual([]);
    expect(found(["repo/.env"], "repo")).toEqual(["folder repo/"]);
    expect(found(["repo/.cache/x"], "cache", "", true)).toEqual(["folder repo/.cache/"]);
  });

  it("AC-23.12 takes no folder rows from the trash, hidden files shown or not", () => {
    const keys = ["r/.coffer-trash/20261128T000000Z-abc123/holiday/a.jpg", "r/.coffer-trash/20261128T000000Z-abc123/holiday/"];
    for (const showHidden of [false, true]) {
      expect(found(keys, "holiday", "r/", showHidden)).toEqual([]);
      expect(found(keys, "trash", "r/", showHidden)).toEqual([]);
    }
  });

  it("AC-23.12 takes no folder from an empty path segment", () => {
    expect(found(["/a//b.txt"], "a")).toEqual(["folder /a/"]);
  });
});
