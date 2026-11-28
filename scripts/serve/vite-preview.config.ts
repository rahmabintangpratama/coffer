import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { parseHeaders } from "../headers/check.ts";
import { headersFor } from "./dist-server.ts";

// `vite preview` with the headers of dist/_headers: a static server that is not ours, to compare the e2e server
// against when a request goes unanswered. Test tooling only; the build itself uses ../../vite.config.ts.
const root = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig({
  root,
  plugins: [
    {
      name: "coffer-preview-headers",
      configurePreviewServer(server) {
        const rules = parseHeaders(readFileSync(`${root}/dist/_headers`, "utf8"));
        server.middlewares.use((request, response, next) => {
          const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
          for (const [name, value] of Object.entries(headersFor(rules, pathname))) response.setHeader(name, value);
          next();
        });
      },
    },
  ],
  preview: { host: "127.0.0.1", port: 4173, strictPort: true },
});
