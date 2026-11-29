// What `pnpm prepush` runs and what it leaves to CI (C-75). Pure, so that it can be tested; run.ts does the work.

/** Run before every push whatever changed: a change anywhere in the shell can move the Files app bar. */
export const ALWAYS: readonly string[] = ["tests/e2e/layout-shift.spec.ts"];
export const PROJECTS: readonly string[] = ["chromium-375", "chromium-1440"];
const CI_ONLY_PROJECTS = ["chromium-768", "webkit-375", "webkit-768", "webkit-1440", "firefox-375", "firefox-1440"];

const SPEC = /^tests\/e2e\/[^/]+\.spec\.ts$/;
/** Files many specs depend on: helpers, fixtures and the configuration. */
const SHARED = /^(playwright\.config\.ts|tests\/(e2e|integration|fixtures)\/(?!.*\.(spec|test)\.ts$|.*\.md$).+)$/;

export interface Selection {
  specs: string[];
  /** Changed shared test files. Running every spec that imports one would be the whole suite, which is CI's. */
  shared: string[];
}

/** The specs for a diff: those it touches, the ones that always run and the ones named by hand. */
export function selectSpecs(changed: readonly string[], extra: readonly string[], exists: (path: string) => boolean): Selection {
  for (const path of extra) if (!SPEC.test(path) || !exists(path)) throw new Error(`Not an end-to-end spec: ${path}`);
  const touched = changed.filter((path) => SPEC.test(path) && exists(path));
  return { specs: [...new Set([...ALWAYS, ...touched, ...extra])].sort(), shared: changed.filter((path) => SHARED.test(path)).sort() };
}

export interface Step {
  name: string;
  command: string;
  args: string[];
}

export const stepsFor = (specs: readonly string[]): Step[] => [
  { name: "gates", command: "pnpm", args: ["gates"] },
  { name: "S3 fixture", command: "docker", args: ["compose", "-f", "tests/integration/docker-compose.yml", "up", "-d", "--wait"] },
  { name: `e2e (${PROJECTS.join(", ")})`, command: "pnpm", args: ["exec", "playwright", "test", ...specs, ...PROJECTS.map((project) => `--project=${project}`)] },
  { name: "Lighthouse", command: "pnpm", args: ["lighthouse"] },
];

export interface Result {
  passed: string[];
  failed: string | null;
  notReached: string[];
}

/** One step after the other; the first that fails ends the run. */
export function runSteps(steps: readonly Step[], exec: (step: Step) => number): Result {
  const passed: string[] = [];
  for (const [index, step] of steps.entries()) {
    if (exec(step) !== 0) return { passed, failed: step.name, notReached: steps.slice(index + 1).map((later) => later.name) };
    passed.push(step.name);
  }
  return { passed, failed: null, notReached: [] };
}

/** The lines for the report: what this run could not show, so that CI is not a surprise. */
export function notRun(selection: Selection, allSpecs: readonly string[]): string[] {
  const left = allSpecs.filter((spec) => !selection.specs.includes(spec));
  return [
    `- every spec in ${CI_ONLY_PROJECTS.join(", ")}`,
    `- ${left.length.toString()} of ${allSpecs.length.toString()} specs, those not selected above, in every browser`,
    ...(selection.shared.length === 0 ? [] : [`- specs affected only through a shared test file, unless selected above: ${selection.shared.join(", ")}`]),
    "- integration tests, size:check, dist:check, headers:check and deploy:check (CI job checks)",
    "- the app behind nginx, Caddy and GitHub Pages (CI jobs deploy-hosts)",
  ];
}

export function argumentsOf(argv: readonly string[]): { base: string | null; extra: string[] } {
  let base: string | null = null;
  const extra: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index] ?? "";
    if (value === "--") continue;
    if (value === "--base") {
      const next = argv[index + 1];
      if (next === undefined) throw new Error("--base needs a commit");
      base = next;
      index += 1;
    } else if (value.startsWith("-")) throw new Error(`Unknown option: ${value}`);
    else extra.push(value);
  }
  return { base, extra };
}
