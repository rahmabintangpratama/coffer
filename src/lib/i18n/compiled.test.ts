// @vitest-environment node
import { readFileSync } from "node:fs";
import { type MessageFormatElement, parse, TYPE } from "@formatjs/icu-messageformat-parser";
import { IntlMessageFormat } from "intl-messageformat";
import { describe, expect, it } from "vitest";
import { mergeTrees } from "../../../scripts/vite/copy-groups.ts";
import { allMessages, loadCopyGroups } from "./messages";
import { lazyCopyGroups } from "./index";

// M12b: the copy reaches the app as ICU ASTs compiled at build time. Every key must read exactly as its source string.
interface Tree { [key: string]: string | Tree }
const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as Tree;
const flatten = (tree: Tree, prefix = ""): [string, string][] =>
  Object.entries(tree).flatMap(([key, value]): [string, string][] => (typeof value === "string" ? [[`${prefix}${key}`, value]] : flatten(value, `${prefix}${key}.`)));
const source = new Map(flatten(mergeTrees(read("../../../design/copy.en.json"), read("./copy.additions.en.json")) as Tree));

/** The values to try for each argument of a message: every plural and select branch, and a plain value otherwise. */
function samples(elements: readonly MessageFormatElement[], into = new Map<string, Set<string | number | Date>>()): Map<string, Set<string | number | Date>> {
  const add = (name: string, ...values: (string | number | Date)[]) => {
    const set = into.get(name) ?? new Set();
    for (const value of values) set.add(value);
    into.set(name, set);
  };
  for (const element of elements) {
    if (element.type === TYPE.argument) add(element.value, "photos");
    else if (element.type === TYPE.number) add(element.value, 0, 1, 2500);
    else if (element.type === TYPE.date || element.type === TYPE.time) add(element.value, new Date(Date.UTC(2026, 10, 29, 12, 0)));
    else if (element.type === TYPE.plural) {
      add(element.value, 0, 1, 2, 5, 1000);
      for (const option of Object.values(element.options)) samples(option.value, into);
    } else if (element.type === TYPE.select) {
      add(element.value, ...Object.keys(element.options), "none-of-these");
      for (const option of Object.values(element.options)) samples(option.value, into);
    } else if (element.type === TYPE.tag) samples(element.children, into);
  }
  return into;
}

/** A few combinations: every value of each argument in turn, the others at their first value. */
function combinations(values: Map<string, Set<string | number | Date>>): Record<string, string | number | Date>[] {
  const names = [...values.keys()];
  const first = Object.fromEntries(names.map((name) => [name, [...(values.get(name) ?? [])][0] ?? ""]));
  const out = [first];
  for (const name of names) for (const value of values.get(name) ?? []) out.push({ ...first, [name]: value });
  return out;
}

describe("M12b compiled messages", () => {
  it("every key of the merged copy is loaded as an AST, and nothing else is", async () => {
    await loadCopyGroups(...lazyCopyGroups());
    const loaded = allMessages();
    expect([...loaded.keys()].sort()).toEqual([...source.keys()].sort());
    for (const [key, message] of loaded) expect(Array.isArray(message), key).toBe(true);
  });

  it("every key formats the same from its AST as from its source string, for every plural and select branch", async () => {
    await loadCopyGroups(...lazyCopyGroups());
    const differ: string[] = [];
    for (const [key, text] of source) {
      const ast = allMessages().get(key);
      if (!Array.isArray(ast)) { differ.push(`${key}: not compiled`); continue; }
      const fromSource = new IntlMessageFormat(text, "en");
      const fromAst = new IntlMessageFormat(ast, "en");
      for (const values of combinations(samples(parse(text)))) {
        const expected = String(fromSource.format(values));
        const got = String(fromAst.format(values));
        if (got !== expected) differ.push(`${key} ${JSON.stringify(values)}: "${got}" instead of "${expected}"`);
      }
    }
    expect(differ).toEqual([]);
  });
});
