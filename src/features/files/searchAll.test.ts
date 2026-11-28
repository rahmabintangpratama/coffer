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

  it("matches the last segment only, case-insensitive, folders included, as rows with size and date", () => {
    const found = matchingItems(objects(["a/report.PDF", "pdf-folder/notes.txt", "x/pdfs/", "b/c/summary.pdf"]), "", " pdf ", false);
    expect(found.map((item) => [item.kind, item.key, item.name])).toEqual([["file", "a/report.PDF", "report.PDF"], ["folder", "x/pdfs/", "pdfs"], ["file", "b/c/summary.pdf", "summary.pdf"]]);
    expect(found[0]).toMatchObject({ size: 3, lastModified: "2026-01-02T03:04:05.000Z", fileKind: "pdf" });
    expect(matchingItems(objects(["a.txt"]), "", "", false)).toEqual([]);
  });
});
