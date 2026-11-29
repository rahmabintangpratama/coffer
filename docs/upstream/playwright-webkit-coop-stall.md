# Playwright bug report draft: WebKit sometimes never shows a page served with COOP

- **Purpose:** a report ready to file with Playwright ([C-67](../open-questions.md#owner-confirmed-decisions), [OQ-45](../open-questions.md#oq-45-webkit-sometimes-never-shows-a-page-served-with-cross-origin-opener-policy)).
- **Status:** Draft. Not posted anywhere; the owner decides.
- **Last updated:** 2026-11-29
- **Source files in `design/`:** none.
- **Related:** [../manual-test-plan.md](../manual-test-plan.md) D4

Everything below this line is the report.

---

## [Bug]: WebKit on Linux sometimes never delivers the response of a page served with `Cross-Origin-Opener-Policy: same-origin`

### Versions

| What | Version |
|---|---|
| Playwright (`@playwright/test`) | 1.65.1 |
| WebKit | 27.2 (Playwright build 2388) |
| Container image | `mcr.microsoft.com/playwright:v1.65.1-noble` |
| OS and architecture in the container | Ubuntu 24.04.5 LTS, aarch64 |
| Node.js and Python in the container | v26.13.1, 3.12.3 |
| Host | macOS 27.2.1 on arm64, Docker 29.8.2 |

A test suite on GitHub Actions `ubuntu-latest` (x64, same Playwright version) shows the same symptom now and then. The minimal reproduction below was run only on aarch64.

### What happens

`page.goto()` to a page with this header sometimes times out. The server receives the request and answers it. Playwright reports the `request` event and then neither `response` nor `requestfailed`.

### Expected

The response arrives, as it does without the header.

### Minimal reproduction

`server.py`:

```python
# Python's own static server, HTTP/1.1, serving one page. COOP=1 adds the header under test.
import http.server, os

PAGE = b"<!doctype html><meta charset=utf-8><title>repro</title><p>ok</p>"

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(PAGE)))
        if os.environ.get("COOP") == "1":
            self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.end_headers()
        self.wfile.write(PAGE)
        self.wfile.flush()
        self.log_message("answered %s from port %s", self.path, self.client_address[1])

    def log_request(self, *args):
        pass

http.server.ThreadingHTTPServer(("127.0.0.1", 8000), Handler).serve_forever()
```

`repro.cjs`:

```js
// Loads "/" in a fresh WebKit context, many times, and reports every load that never gets a response.
const { webkit, devices } = require("@playwright/test");

const total = Number(process.env.N ?? 8000);

(async () => {
  let next = 0, done = 0, stalls = 0;
  await Promise.all([0, 1].map(async () => {
    const browser = await webkit.launch();
    while (next < total) {
      const load = next++;
      const context = await browser.newContext({ ...devices["Desktop Safari"] });
      const page = await context.newPage();
      const seen = [];
      page.on("request", (r) => seen.push(`> ${r.method()} ${r.url()}`));
      page.on("response", (r) => seen.push(`< ${r.status()} ${r.url()}`));
      page.on("requestfailed", (r) => seen.push(`failed ${r.url()} ${r.failure()?.errorText}`));
      try {
        await page.goto("http://127.0.0.1:8000/", { timeout: 15_000 });
      } catch (error) {
        if (error.name !== "TimeoutError") throw error;
        stalls++;
        console.log(new Date().toISOString(), `STALL at load ${load}, the browser reported: ${JSON.stringify(seen)}`);
      }
      await context.close();
      if (++done % 1000 === 0) console.log(`loads ${done}, stalls ${stalls}`);
    }
    await browser.close();
  }));
  console.log(JSON.stringify({ loads: done, stalls }));
})();
```

Run each setting with the server in one shell and the loop in another:

```sh
npm install @playwright/test@1.65.1 && npx playwright install --with-deps webkit
COOP=1 python3 server.py 2> server.log
node repro.cjs
# then stop the server and repeat with COOP=0
```

The loop uses two browsers at once and a new context for every load. 8,000 loads took four to nine minutes in the container above. The stall is rare, so a short run can show none.

### Results of the minimal reproduction

| Header | Loads | Stalls |
|---|---|---|
| `Cross-Origin-Opener-Policy: same-origin` | 8,000 | 6 |
| none | 8,000 | 0 |

### Earlier runs with a real single-page app

Same container, the built files of one app, `page.goto("/")` in a new context each time:

| Server | Headers | Stalls |
|---|---|---|
| a small Node `http` static server | the app's headers, COOP among them | 15 of 8,000 (also 6 of 4,000 and 1 of 6,000) |
| Python `http.server`, HTTP/1.1 | COOP only | 18 of 8,000 |
| the Node server | all but COOP | 0 of 8,000 |
| the Node server | none | 0 of 8,000 |
| Python `http.server`, HTTP/1.1 | none | 0 of 6,000 |

### Logs

Loop output with `COOP=1`:

```
2026-11-28T23:16:52.177Z STALL at load 480, the browser reported: ["> GET http://127.0.0.1:8000/"]
loads 1000, stalls 1
loads 2000, stalls 1
2026-11-28T23:18:53.173Z STALL at load 2451, the browser reported: ["> GET http://127.0.0.1:8000/"]
loads 3000, stalls 2
loads 4000, stalls 2
loads 5000, stalls 2
2026-11-28T23:22:06.794Z STALL at load 5270, the browser reported: ["> GET http://127.0.0.1:8000/"]
loads 6000, stalls 3
2026-11-28T23:23:15.810Z STALL at load 6159, the browser reported: ["> GET http://127.0.0.1:8000/"]
loads 7000, stalls 4
2026-11-28T23:24:23.606Z STALL at load 7015, the browser reported: ["> GET http://127.0.0.1:8000/"]
2026-11-28T23:24:55.803Z STALL at load 7394, the browser reported: ["> GET http://127.0.0.1:8000/"]
loads 8000, stalls 6
{"loads":8000,"stalls":6}
```

Loop output with `COOP=0` ends with `{"loads":8000,"stalls":0}`.

The server log of the `COOP=1` run has 8,000 `answered /` lines for 8,000 loads, so the requests of the stalled loads were answered too. Its first lines:

```
127.0.0.1 - - [28/Nov/2026 23:16:10] answered / from port 44150
127.0.0.1 - - [28/Nov/2026 23:16:10] answered / from port 44146
127.0.0.1 - - [28/Nov/2026 23:16:10] answered / from port 44154
```

### Notes

- A guess, not shown: the header moves the page to another browsing context group, and the stall is in that process switch.
- Not known: whether Safari on macOS or iOS does the same. 30 reloads in Safari 27.2 on macOS showed none, too few to rule it out.
