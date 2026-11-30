import { describe, expect, it, vi } from "vitest";
import type { ConflictAnswer } from "@/features/transfers";
import { copyCandidate, decideTargets, stemLength, targetIn } from "./targets";

const never = (): Promise<ConflictAnswer> => Promise.reject(new Error("should not ask"));
const answer = (choice: ConflictAnswer["choice"], applyToAll = false) => () => Promise.resolve<ConflictAnswer>({ choice, applyToAll });
const existsIn = (...keys: string[]) => (key: string) => Promise.resolve(keys.includes(key));

describe("AC-33.1 and AC-33.3 copy names", () => {
  it("proposes name (copy).ext and then increments", () => {
    expect(copyCandidate("report.pdf", 1)).toBe("report (copy).pdf");
    expect(copyCandidate("report.pdf", 2)).toBe("report (copy 2).pdf");
    expect(copyCandidate("report.pdf", 10)).toBe("report (copy 10).pdf");
  });
  it("uses the last extension, and the end of a name with none or a leading dot", () => {
    expect(copyCandidate("a.tar.gz", 1)).toBe("a.tar (copy).gz");
    expect(copyCandidate("README", 1)).toBe("README (copy)");
    expect(copyCandidate(".env", 1)).toBe(".env (copy)");
  });
});

describe("FR-32 edge case: the extension stays out of the selection", () => {
  it("selects the stem only", () => {
    expect(stemLength("photo.jpg")).toBe(5);
    expect(stemLength("a.tar.gz")).toBe(5);
    expect(stemLength("README")).toBe(6);
    expect(stemLength(".env")).toBe(4);
  });
});

describe("targets", () => {
  it("puts an item in a folder, with the slash of a folder", () => {
    expect(targetIn("a/b/", { key: "x/f.txt", name: "f.txt", kind: "file" })).toBe("a/b/f.txt");
    expect(targetIn("", { key: "x/d/", name: "d", kind: "folder" })).toBe("d/");
  });
});

describe("AC-32.3 conflicts at the destination", () => {
  const moves = [
    { source: "s/a.txt", target: "d/a.txt" },
    { source: "s/b.txt", target: "d/b.txt" },
    { source: "s/c.txt", target: "d/c.txt" },
  ];

  it("passes everything through when nothing exists, without asking", async () => {
    expect(await decideTargets(moves, existsIn(), never)).toEqual(moves);
  });

  it("asks once per clash and says how many are left", async () => {
    const remaining: number[] = [];
    const result = await decideTargets(moves, existsIn("d/a.txt", "d/c.txt"), (question) => {
      remaining.push(question.remaining);
      return answer("skip")();
    });
    expect(remaining).toEqual([2, 1]);
    expect(result.map((move) => move.source)).toEqual(["s/b.txt"]);
  });

  it("Replace keeps the target, so the old object is overwritten", async () => {
    expect(await decideTargets(moves, existsIn("d/a.txt"), answer("replace"))).toEqual(moves);
  });

  it("Apply to all answers the rest without asking again", async () => {
    const ask = vi.fn(answer("replace", true));
    await decideTargets(moves, existsIn("d/a.txt", "d/b.txt", "d/c.txt"), ask);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("Keep both picks the first free name for an object", async () => {
    const result = await decideTargets([moves[0]!], existsIn("d/a.txt", "d/a (1).txt"), answer("keepBoth"));
    expect(result).toEqual([{ source: "s/a.txt", target: "d/a (2).txt" }]);
  });

  it("Keep both for a folder renames the folder and keeps its slash", async () => {
    const result = await decideTargets([{ source: "s/dir/", target: "d/dir/" }], existsIn("d/dir/"), answer("keepBoth"));
    expect(result).toEqual([{ source: "s/dir/", target: "d/dir (1)/" }]);
  });

  it("a folder clash asks with the folder flag, and Merge keeps the target prefix", async () => {
    const ask = vi.fn(answer("replace"));
    const folder = { source: "s/dir/", target: "d/dir/" };
    expect(await decideTargets([folder], existsIn("d/dir/"), ask)).toEqual([{ ...folder, merged: true }]);
    expect(ask).toHaveBeenCalledWith({ key: "d/dir/", remaining: 1, folder: true });
  });

  it("a file clash does not carry the folder flag", async () => {
    const ask = vi.fn(answer("skip"));
    await decideTargets([moves[0]!], existsIn("d/a.txt"), ask);
    expect(ask).toHaveBeenCalledWith({ key: "d/a.txt", remaining: 1 });
  });

  it("Apply to all holds for files and folders separately", async () => {
    const mixed = [moves[0]!, { source: "s/dir/", target: "d/dir/" }, moves[1]!, { source: "s/two/", target: "d/two/" }];
    const remaining: number[] = [];
    const result = await decideTargets(mixed, existsIn("d/a.txt", "d/b.txt", "d/dir/", "d/two/"), (question) => {
      remaining.push(question.remaining);
      return Promise.resolve({ choice: "skip", applyToAll: true });
    });
    expect(remaining).toEqual([2, 2]);
    expect(result).toEqual([]);
  });
});

describe("AC-32.6 AU-5 two items planned onto one target", () => {
  const twice = [{ source: "x/n.txt", target: "d/n.txt" }, { source: "y/n.txt", target: "d/n.txt" }];

  it("keeps both without asking, so neither replaces the other", async () => {
    expect((await decideTargets(twice, existsIn(), never)).map((move) => move.target)).toEqual(["d/n.txt", "d/n (1).txt"]);
  });

  it("also when the person answered Replace for the first", async () => {
    expect((await decideTargets(twice, existsIn("d/n.txt"), answer("replace", true))).map((move) => move.target)).toEqual(["d/n.txt", "d/n (1).txt"]);
  });

  it("never gives two items the same Keep both name, nor one that another item is going to", async () => {
    const moves = [{ source: "z/n (1).txt", target: "d/n (1).txt" }, { source: "x/n.txt", target: "d/n.txt" }, { source: "y/n.txt", target: "d/n.txt" }];
    const targets = (await decideTargets(moves, existsIn("d/n.txt"), answer("keepBoth", true))).map((move) => move.target);
    expect(new Set(targets).size).toBe(3);
    expect(targets[0]).toBe("d/n (1).txt");
  });

  it("does not merge two folders of one name without a word", async () => {
    const folders = [{ source: "x/f/", target: "d/f/" }, { source: "y/f/", target: "d/f/" }];
    expect((await decideTargets(folders, existsIn(), never)).map((move) => move.target)).toEqual(["d/f/", "d/f (1)/"]);
  });
});

describe("AC-32.7 AU-8 a folder answered Merge", () => {
  it("is marked, so that no Undo is offered for it", async () => {
    const moves = [{ source: "a/f/", target: "b/f/" }, { source: "a/x.txt", target: "b/x.txt" }];
    const result = await decideTargets(moves, existsIn("b/f/", "b/x.txt"), answer("replace"));
    expect(result).toEqual([{ source: "a/f/", target: "b/f/", merged: true }, { source: "a/x.txt", target: "b/x.txt" }]);
  });
});
