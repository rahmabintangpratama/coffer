import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeBase } from "./base.ts";
import { isolationProblems } from "./isolation.ts";
import { GENERATED, type HeaderConfig, readConfig } from "./render.ts";

/**
 * `pnpm deploy:build` writes every host configuration from deploy/headers.json and the boot script (ADR-012);
 * `pnpm deploy:check` fails when a committed file differs, or when the source or a file lacks the opener policy (isolation.ts). For a subpath build, `--base /coffer/ --out <dir>` writes the variants there instead.
 */
export function drift(root: string, config: HeaderConfig): string[] {
  return Object.entries(GENERATED).flatMap(([path, render]) => {
    const file = join(root, path);
    return existsSync(file) && readFileSync(file, "utf8") === render(config) ? [] : [path];
  });
}

function main(): void {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };
  const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const config = readConfig();
  if (args.includes("--check")) {
    const stale = drift(repo, config);
    for (const path of stale) console.error(`${path} differs from its source: run pnpm deploy:build.`);
    const read = (path: string) => (existsSync(join(repo, path)) ? readFileSync(join(repo, path), "utf8") : undefined);
    const unsafe = isolationProblems(config, read);
    for (const problem of unsafe) console.error(problem);
    const passed = stale.length === 0 && unsafe.length === 0;
    if (passed) console.log("Host configurations match deploy/headers.json.");
    process.exit(passed ? 0 : 1);
  }
  const base = normalizeBase(option("--base"));
  const out = option("--out");
  if (base !== "/" && out === undefined) {
    console.error("A subpath variant is not committed: give --out <dir> with --base.");
    process.exit(1);
  }
  for (const [path, render] of Object.entries(GENERATED)) {
    const file = join(out ?? repo, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, render(config, base));
    console.log(`Wrote ${relative(process.cwd(), file)}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
