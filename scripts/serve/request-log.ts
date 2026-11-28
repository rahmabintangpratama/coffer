import { appendFileSync, mkdirSync } from "node:fs";
import type { Server } from "node:http";
import type { Socket } from "node:net";
import { dirname } from "node:path";

// What the e2e static server saw, to tell a request that never arrived from one it did not answer
// (docs/open-questions.md, tracked flaky tests). Test tooling only: the app's requests carry no secrets here,
// because keys never go to the static host.

export type Log = (line: string) => void;

/** Appends each line at once: the test runner kills the server, and buffered lines would be lost with it. */
export function fileLog(path: string): Log {
  mkdirSync(dirname(path), { recursive: true });
  return (line) => { appendFileSync(path, `${line}\n`); };
}

/** How late the one-second timer must be before the process is reported as stalled. */
const LAG_MS = 500;

/**
 * Logs connections, requests and answers, each line stamped in UTC so it can be matched with a trace. `c` numbers a
 * connection, `r` a request on it.
 */
export function logServer(server: Server, log: Log): void {
  const write = (line: string) => { log(`${new Date().toISOString()} ${line}`); };
  // Keyed by the stream: `clientError` hands out the same socket typed as one.
  const ids = new WeakMap<object, { id: number; requests: number }>();
  let connections = 0;

  server.on("connection", (socket: Socket) => {
    const entry = { id: ++connections, requests: 0 };
    ids.set(socket, entry);
    write(`c${entry.id.toString()} open from ${socket.remoteAddress ?? "?"}:${(socket.remotePort ?? 0).toString()}`);
    socket.on("error", (error: NodeJS.ErrnoException) => { write(`c${entry.id.toString()} socket error ${error.code ?? error.message}`); });
    socket.on("close", () => { write(`c${entry.id.toString()} closed after ${entry.requests.toString()} requests`); });
  });

  server.prependListener("request", (request, response) => {
    const entry = ids.get(request.socket);
    if (!entry) return;
    entry.requests += 1;
    const name = `c${entry.id.toString()} r${entry.requests.toString()}`;
    const started = Date.now();
    write(`${name} ${request.method ?? "?"} ${request.url ?? ""}`);
    response.on("finish", () => { write(`${name} sent ${response.statusCode.toString()} in ${(Date.now() - started).toString()} ms`); });
    response.on("close", () => { if (!response.writableFinished) write(`${name} closed unanswered after ${(Date.now() - started).toString()} ms`); });
    response.on("error", (error: NodeJS.ErrnoException) => { write(`${name} response error ${error.code ?? error.message}`); });
  });

  // With a listener Node no longer answers a bad request itself, so this does what it did.
  server.on("clientError", (error: NodeJS.ErrnoException, socket) => {
    const entry = ids.get(socket);
    write(`c${(entry?.id ?? 0).toString()} client error ${error.code ?? error.message}`);
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    else socket.destroy();
  });

  let expected = Date.now() + 1000;
  const timer = setInterval(() => {
    const late = Date.now() - expected;
    if (late > LAG_MS) write(`server stalled for ${late.toString()} ms`);
    expected = Date.now() + 1000;
  }, 1000);
  timer.unref();
  server.on("close", () => { clearInterval(timer); });
  server.on("listening", () => { write("listening"); });
}
