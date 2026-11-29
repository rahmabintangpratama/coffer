import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { visualizer } from "rollup-plugin-visualizer";
import { defineConfig } from "vite";
import { copyGroups } from "./scripts/vite/copy-groups.ts";
import { assetNames } from "./scripts/vite/asset-names.ts";
import { appVersion, sourceUrl } from "./scripts/vite/app-version.ts";
import { deploy, deployTarget } from "./scripts/vite/deploy.ts";
import { normalizeBase } from "./scripts/deploy/base.ts";
import { providerCount } from "./scripts/vite/provider-count.ts";
import { stripAgentDocs } from "./scripts/vite/strip-agent-docs.ts";

const root = (path: string) => fileURLToPath(new URL(path, import.meta.url));
// The path the site is served under (ADR-010). Routes are in the fragment, so only asset addresses depend on it.
const base = normalizeBase(process.env.COFFER_BASE);

export default defineConfig({
  base,
  // No fallback to the app for an unknown address, in the preview server as on the hosts (ADR-012).
  appType: "mpa",
  plugins: [
    react(),
    tailwindcss(),
    copyGroups(),
    stripAgentDocs(),
    deploy(base, deployTarget(process.env.COFFER_TARGET)),
    // `pnpm size:analyze` writes per-module sizes next to dist/, outside it (dist/ ships only what C-22 allows).
    ...(process.env.COFFER_ANALYZE === "1" ? [visualizer({ filename: "bundle-stats.json", template: "raw-data", gzipSize: true })] : []),
  ],
  define: { __PROVIDER_COUNT__: JSON.stringify(providerCount()), __APP_VERSION__: JSON.stringify(appVersion()), __SOURCE_URL__: JSON.stringify(sourceUrl()) },
  resolve: {
    alias: {
      "@": root("./src"),
      "@design": root("./design"),
      // M12b: messages are compiled at build time, so intl-messageformat gets the parser-free build of its parser module.
      "@formatjs/icu-messageformat-parser": fileURLToPath(import.meta.resolve("@formatjs/icu-messageformat-parser/no-parser.js")),
    },
  },
  build: {
    target: "es2022",
    sourcemap: false,
    // A dynamic import of a module that is also imported statically splits nothing: the intent and the bundle differ,
    // so the build fails instead of warning.
    rolldownOptions: {
      output: assetNames,
      // Thrown here: vite 8 only prints a log the handler is asked to raise to an error.
      onLog(level, log, handler) {
        if (log.code === "INEFFECTIVE_DYNAMIC_IMPORT") throw new Error(log.message);
        handler(level, log);
      },
    },
  },
});
