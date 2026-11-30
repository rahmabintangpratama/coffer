import { CompleteMultipartUploadCommand, CreateMultipartUploadCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client, UploadPartCommand } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runOperation } from "@/lib/s3/operations";
import { interrupt, resume, startEntry, type JournalStore } from "@/lib/storage/journal";
import type { JournalEntry } from "@/lib/types";
import { createBucket, createClient } from "./client";
import { admin } from "./config";

// AC-45.5, D-59: a source object is deleted only after the destination is verified to hold it. Run against a real server,
// for every operation that deletes a source: move, rename, trash and restore.
const client: S3Client = createClient(admin);
const MIB = 1024 * 1024;
let bucket = "";
beforeAll(async () => { bucket = await createBucket(client, "ops-safe"); }, 30_000);
afterAll(() => { client.destroy(); });

const DELETING = ["move", "rename", "trash", "restore"] as const;
const unique = (name: string) => `${name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;

function memoryJournal(): JournalStore & { entries: Map<string, JournalEntry> } {
  const entries = new Map<string, JournalEntry>();
  return {
    entries,
    put: (entry) => { entries.set(entry.id, entry); return Promise.resolve(); },
    get: (id) => Promise.resolve(entries.get(id)),
    list: () => Promise.resolve([...entries.values()]),
    delete: (id) => { entries.delete(id); return Promise.resolve(); },
  };
}

const run = (source: string, target: string, kind: JournalEntry["kind"], using: S3Client = client, journal = memoryJournal()) =>
  runOperation({ client: using, journal, entry: startEntry({ id: unique("op"), kind, connectionId: "c1", endpoint: "http://x", bucket, source, target }) });

const put = (key: string, body: string | Uint8Array) => client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentLength: Buffer.byteLength(body) }));
const read = async (key: string) => Buffer.from((await (await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body?.transformToByteArray()) ?? []);
const keys = async (prefix: string) => ((await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }))).Contents ?? []).map((object) => object.Key ?? "").sort();

/** An object stored in two parts, so its ETag says nothing about its content. Returns its bytes. */
async function inTwoParts(key: string, byte: number): Promise<Buffer> {
  const parts = [new Uint8Array(5 * MIB).fill(byte), new Uint8Array(1024).fill(byte)];
  const { UploadId = "" } = await client.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: key }));
  const done: { PartNumber: number; ETag: string }[] = [];
  for (const [index, body] of parts.entries()) {
    const { ETag = "" } = await client.send(new UploadPartCommand({ Bucket: bucket, Key: key, UploadId, PartNumber: index + 1, Body: body }));
    done.push({ PartNumber: index + 1, ETag });
  }
  await client.send(new CompleteMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId, MultipartUpload: { Parts: done } }));
  return Buffer.concat(parts);
}

interface Output { output: Record<string, unknown> }

/** A client whose answers the test changes: `answer` replaces the request, `edit` changes what came back. */
function tampered(change: { answer?: (command: string, input: Record<string, unknown>) => unknown; edit?: (command: string, input: Record<string, unknown>, output: Record<string, unknown>) => void | Promise<void> }): S3Client {
  const faulty = createClient(admin);
  faulty.middlewareStack.add(
    (next, context) => async (args) => {
      const command = context.commandName ?? "";
      const input = args.input as Record<string, unknown>;
      const instead = change.answer?.(command, input);
      if (instead !== undefined) return { output: instead, response: {} } as never;
      const result = await next(args);
      await change.edit?.(command, input, (result as unknown as Output).output);
      return result;
    },
    { step: "initialize", name: unique("tamper") },
  );
  return faulty;
}

describe.each(DELETING)("AC-45.5 %s", (kind) => {
  it("over an existing object of the same size and other content: the destination gets the source, then the source goes", async () => {
    const root = unique(`same-${kind}`);
    await put(`${root}/src/a.txt`, "from the source..");
    await put(`${root}/dst/a.txt`, "from somewhere el");
    expect((await run(`${root}/src/a.txt`, `${root}/dst/a.txt`, kind)).status).toBe("done");
    expect((await read(`${root}/dst/a.txt`)).toString()).toBe("from the source..");
    expect(await keys(`${root}/src/`)).toEqual([]);
  });

  it("the same for objects stored in parts", async () => {
    const root = unique(`parts-${kind}`);
    const source = await inTwoParts(`${root}/src/a.bin`, 1);
    await inTwoParts(`${root}/dst/a.bin`, 2);
    expect((await run(`${root}/src/a.bin`, `${root}/dst/a.bin`, kind)).status).toBe("done");
    expect((await read(`${root}/dst/a.bin`)).equals(source)).toBe(true);
    expect(await keys(`${root}/src/`)).toEqual([]);
  }, 60_000);

  it("keeps the source when the provider answers the copy as done and the destination holds something else", async () => {
    const root = unique(`ghost-${kind}`);
    const source = await inTwoParts(`${root}/src/a.bin`, 1);
    const other = await inTwoParts(`${root}/dst/a.bin`, 2);
    const ghost = tampered({ answer: (command) => (command === "CopyObjectCommand" ? { CopyObjectResult: { ETag: '"0123456789abcdef0123456789abcdef"' } } : undefined) });
    expect((await run(`${root}/src/a.bin`, `${root}/dst/a.bin`, kind, ghost)).status).toBe("interrupted");
    expect((await read(`${root}/src/a.bin`)).equals(source)).toBe(true);
    expect((await read(`${root}/dst/a.bin`)).equals(other)).toBe(true);
  }, 60_000);

  it("keeps the source when the copy fails", async () => {
    const root = unique(`fail-${kind}`);
    await put(`${root}/src/a.txt`, "keep me");
    const broken = tampered({ edit: () => undefined, answer: (command) => { if (command === "CopyObjectCommand") throw Object.assign(new Error("no"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }); return undefined; } });
    const result = await run(`${root}/src/a.txt`, `${root}/dst/a.txt`, kind, broken);
    expect(result).toMatchObject({ status: "interrupted", failures: [{ key: `${root}/src/a.txt`, code: "accessDenied" }] });
    expect((await read(`${root}/src/a.txt`)).toString()).toBe("keep me");
    expect(await keys(`${root}/dst/`)).toEqual([]);
  });

  it("keeps a source that was written again while it was being copied", async () => {
    const root = unique(`race-${kind}`);
    await put(`${root}/src/a.txt`, "first version");
    const racing = tampered({ edit: async (command) => { if (command === "CopyObjectCommand") await put(`${root}/src/a.txt`, "a newer version"); } });
    expect((await run(`${root}/src/a.txt`, `${root}/dst/a.txt`, kind, racing)).status).toBe("interrupted");
    expect((await read(`${root}/src/a.txt`)).toString()).toBe("a newer version");
  });
});

describe("AC-45.5 keys that are easy to get wrong", () => {
  const NAMES = ["a b+c.txt", "100% #1?.txt", "q&a=b;c,d.txt", "quote's (1)!*.txt", "ünï-日本語-😀.txt", "a%20b%2Fc.txt", ".hidden", "trailing.dot.", " spaced ", "deep/folder/", "empty folder ü/"];

  it("moves each, over other objects of the same size, with nothing lost", async () => {
    const root = unique("odd");
    for (const name of NAMES) {
      const folder = name.endsWith("/");
      await put(`${root}/src ü/${name}`, folder ? "" : `source of ${name}`);
      if (!folder) await put(`${root}/dst+%/${name}`, `target of ${name}`);
    }
    const result = await run(`${root}/src ü/`, `${root}/dst+%/`, "move");
    expect(result).toMatchObject({ status: "done", total: NAMES.length });
    expect(await keys(`${root}/src ü/`)).toEqual([]);
    expect(await keys(`${root}/dst+%/`)).toEqual(NAMES.map((name) => `${root}/dst+%/${name}`).sort());
    for (const name of NAMES) if (!name.endsWith("/")) expect((await read(`${root}/dst+%/${name}`)).toString()).toBe(`source of ${name}`);
  }, 60_000);

  it("verifies them through the listing when the provider's CORS rule hides the ETag header", async () => {
    const root = unique("hidden-etag");
    await put(`${root}/src/ü a+b.txt`, "from the source..");
    await put(`${root}/dst/ü a+b.txt`, "from somewhere el");
    const blind = tampered({ edit: (command, _input, output) => { if (command === "HeadObjectCommand") delete output.ETag; } });
    expect((await run(`${root}/src/ü a+b.txt`, `${root}/dst/ü a+b.txt`, "move", blind)).status).toBe("done");
    expect((await read(`${root}/dst/ü a+b.txt`)).toString()).toBe("from the source..");
    expect(await keys(`${root}/src/`)).toEqual([]);
  });

  it("keeps every source when no ETag can be had at all", async () => {
    const root = unique("no-etag");
    await put(`${root}/src/a.txt`, "keep me");
    const none = tampered({
      edit: (command, _input, output) => {
        if (command === "HeadObjectCommand") delete output.ETag;
        if (command === "ListObjectsV2Command") for (const object of (output.Contents ?? []) as { ETag?: string }[]) delete object.ETag;
      },
    });
    expect((await run(`${root}/src/a.txt`, `${root}/dst/a.txt`, "move", none)).status).toBe("interrupted");
    expect((await read(`${root}/src/a.txt`)).toString()).toBe("keep me");
  });
});

describe("AC-45.9 AU-9 an entry that keeps what is at the target", () => {
  const keeping = (source: string, target: string, kind: JournalEntry["kind"]) => runOperation({ client, journal: memoryJournal(), entry: startEntry({ id: unique("op"), kind, connectionId: "c1", endpoint: "http://x", bucket, source, target, keepTargets: true }) });

  it("leaves another object there, and keeps its source", async () => {
    const root = unique("keep");
    await put(`${root}/trash/a.txt`, "from the trash..");
    await put(`${root}/trash/b.txt`, "also from trash");
    await put(`${root}/a.txt`, "written since....");
    const result = await keeping(`${root}/trash/`, `${root}/out/`, "restore");
    expect(result.status).toBe("done");
    await put(`${root}/trash2/a.txt`, "from the trash..");
    await put(`${root}/there/a.txt`, "written since....");
    const second = await keeping(`${root}/trash2/`, `${root}/there/`, "restore");
    expect(second).toMatchObject({ status: "interrupted", failures: [{ key: `${root}/trash2/a.txt`, code: "conflict" }] });
    expect((await read(`${root}/there/a.txt`)).toString()).toBe("written since....");
    expect((await read(`${root}/trash2/a.txt`)).toString()).toBe("from the trash..");
  });

  it("goes on where the object there is already the same", async () => {
    const root = unique("same-keep");
    await put(`${root}/src/a.txt`, "identical");
    await put(`${root}/dst/a.txt`, "identical");
    expect((await keeping(`${root}/src/a.txt`, `${root}/dst/a.txt`, "move")).status).toBe("done");
    expect(await keys(`${root}/src/`)).toEqual([]);
  });
});

describe("AC-45.10 AU-13 a folder moved into a folder that holds it", () => {
  it.each(DELETING)("never writes over its own objects: %s", async (kind) => {
    const root = unique(`nest-${kind}`);
    await put(`${root}/p/p/p/x`, "the deeper one");
    await put(`${root}/p/p/x`, "the upper one");
    const result = await run(`${root}/p/p/`, `${root}/p/`, kind);
    expect(result.status).toBe("interrupted");
    expect(result.failures).toEqual([{ key: `${root}/p/p/p/x`, code: "conflict" }]);
    expect((await read(`${root}/p/x`)).toString()).toBe("the upper one");
    expect((await read(`${root}/p/p/p/x`)).toString()).toBe("the deeper one");
  });
});

describe("AC-45.5 a batch that fails in part", () => {
  it("moves what it can, keeps exactly the sources that failed, and a resume finishes them", async () => {
    const root = unique("partial");
    const names = Array.from({ length: 12 }, (_, n) => `f-${n.toString().padStart(2, "0")}.txt`);
    for (const name of names) await put(`${root}/src/${name}`, `source of ${name}`);
    const bad = new Set(["f-03.txt", "f-07.txt"]);
    const flaky = tampered({ answer: (command, input) => { if (command === "CopyObjectCommand" && bad.has(String(input.Key).split("/").at(-1) ?? "")) throw Object.assign(new Error("no"), { name: "InternalError", $metadata: { httpStatusCode: 500 } }); return undefined; } });
    const journal = memoryJournal();
    const first = await run(`${root}/src/`, `${root}/dst/`, "move", flaky, journal);
    expect(first.status).toBe("interrupted");
    expect(await keys(`${root}/src/`)).toEqual([...bad].sort().map((name) => `${root}/src/${name}`));
    expect(await keys(`${root}/dst/`)).toHaveLength(10);
    const done = await runOperation({ client, journal, entry: resume(interrupt(first)) });
    expect(done.status).toBe("done");
    expect(await keys(`${root}/src/`)).toEqual([]);
    for (const name of names) expect((await read(`${root}/dst/${name}`)).toString()).toBe(`source of ${name}`);
  }, 60_000);
});
