/**
 * `pnpm prepush [--base <commit>] [spec ...]`: everything to run before a push (C-75). The gates, the end-to-end specs
 * the diff touches (with the app-bar layout spec) in Chromium at 375 and 1440, then Lighthouse, each unpiped, stopping at
 * the first failure. The pre-push hook runs it. A change in `src/` does not select specs by itself: name them.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { connect } from "node:net";
import { argumentsOf, notRun, runSteps, selectSpecs, stepsFor } from "./plan.ts";

/** The ports of the end-to-end and Lighthouse servers. */
const PORTS = [4173, 4174];

const git = (...args: string[]): string[] => execFileSync("git", args, { encoding: "utf8" }).split("\n").filter((line) => line !== "");

const answers = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => { resolve(false); });
  });

async function main(): Promise<number> {
  const { base, extra } = argumentsOf(process.argv.slice(2));
  // A server left running would be reused, and the specs would test an old build.
  for (const port of PORTS) {
    if (await answers(port)) {
      console.error(`prepush: something is listening on port ${port.toString()}. Stop it first (pkill -f dist-server.ts).`);
      return 1;
    }
  }
  const [from = ""] = base === null ? git("merge-base", "HEAD", "origin/main") : [base];
  // Committed and uncommitted changes since the base, and new files.
  const changed = [...git("diff", "--name-only", from), ...git("ls-files", "--others", "--exclude-standard")];
  const selection = selectSpecs(changed, extra, existsSync);
  console.log(`prepush: changes since ${from.slice(0, 7)}; specs: ${selection.specs.join(", ")}`);
  const result = runSteps(stepsFor(selection.specs), (step) => {
    console.log(`\nprepush: ${step.name}`);
    return spawnSync(step.command, step.args, { stdio: "inherit" }).status ?? 1;
  });
  const allSpecs = readdirSync("tests/e2e").filter((name) => name.endsWith(".spec.ts")).map((name) => `tests/e2e/${name}`);
  console.log(`\nprepush: passed: ${result.passed.join(", ") || "none"}`);
  if (result.failed !== null) console.error(`prepush: FAILED: ${result.failed}. Not reached: ${result.notReached.join(", ") || "none"}`);
  console.log(["prepush: not run here, CI is the first run of:", ...notRun(selection, allSpecs)].join("\n"));
  return result.failed === null ? 0 : 1;
}

process.exitCode = await main().catch((error: unknown) => {
  console.error(`prepush: ${error instanceof Error ? error.message : "failed"}`);
  return 1;
});
