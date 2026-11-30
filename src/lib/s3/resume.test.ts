// @vitest-environment node
import type { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { RequestPool } from "./pool";
import { checkFile, DifferentFileError, MIB, resumeUpload, sampleHash, type UploadBody, uploadObject, type UploadRecord, type UploadStateStore } from "./upload";

// FR-42, D-55: continuing a multipart upload after a reload, against a fake client. The provider's list of parts is the truth.
interface Call { name: string; input: Record<string, unknown> }
interface Listed { PartNumber: number; ETag: string; Size: number }

const MODIFIED = Date.parse("2026-11-20T10:00:00Z");
/** 40 MiB in parts of 8 MiB: five parts. */
const SIZE = 40 * MIB;
/** A file of zeros; `changedAt` makes one byte of it different. */
const body = (over: Partial<{ name: string; size: number; lastModified: number; changedAt: number }> = {}): UploadBody => {
  const size = over.size ?? SIZE;
  const slice = (start: number, end: number) => ({
    arrayBuffer: () => {
      const bytes = new Uint8Array(end - start);
      if (over.changedAt !== undefined && over.changedAt >= start && over.changedAt < end) bytes[over.changedAt - start] = 1;
      return Promise.resolve(bytes.buffer);
    },
  });
  return { size, type: "application/octet-stream", name: over.name ?? "film.mp4", lastModified: over.lastModified ?? MODIFIED, slice };
};
const KIB = 1024;
/** What a record holds for the file of zeros of each size used here. */
const SAMPLES = new Map(await Promise.all([SIZE, 17 * MIB].map(async (size) => [size, await sampleHash(body({ size }))] as const)));
/** The parts this browser noted as sent, with the ETags the provider answered. */
const recorded = (...numbers: number[]) => numbers.map((n) => ({ partNumber: n, etag: `"e${n.toString()}"` }));
const record = (over: Partial<UploadRecord> = {}): UploadRecord => ({
  sample: SAMPLES.get(over.size ?? SIZE) ?? "",
  id: "t1", connectionId: "c1", endpoint: "https://s3.example.test", bucket: "b", key: "dir/film (1).mp4", uploadId: "up-old", partSize: 8 * MIB, size: SIZE,
  parts: recorded(1, 2), startedAt: "2026-11-29T00:00:00.000Z", file: { name: "film.mp4", lastModified: MODIFIED }, ...over,
});
const there = (...numbers: number[]): Listed[] => numbers.map((n) => ({ PartNumber: n, ETag: `"e${n.toString()}"`, Size: 8 * MIB }));
const gone = () => { throw Object.assign(new Error("The specified upload does not exist."), { name: "NoSuchUpload", $metadata: { httpStatusCode: 404 } }); };

function fake(handlers: Partial<Record<string, (input: Record<string, unknown>, call: number) => unknown>> = {}) {
  const calls: Call[] = [];
  const counts: Record<string, number> = {};
  const client = {
    send: vi.fn((command: { constructor: { name: string }; input: Record<string, unknown> }, options?: { abortSignal?: AbortSignal }) => {
      const name = command.constructor.name.replace("Command", "");
      calls.push({ name, input: command.input });
      const call = (counts[name] = (counts[name] ?? 0) + 1);
      return Promise.resolve().then(() => {
        if (options?.abortSignal?.aborted) throw Object.assign(new Error("x"), { name: "AbortError" });
        const handler = handlers[name];
        if (handler) return handler(command.input, call);
        if (name === "ListParts") return { Parts: there(1, 2), IsTruncated: false };
        if (name === "CreateMultipartUpload") return { UploadId: "up-new" };
        if (name === "UploadPart") return { ETag: `"sent-${String(command.input.PartNumber)}"` };
        return {};
      });
    }),
  };
  return { client: client as unknown as S3Client, calls, names: () => calls.map((call) => call.name), sent: () => calls.filter((call) => call.name === "UploadPart").map((call) => call.input.PartNumber as number).sort() };
}

function memoryStore(initial?: UploadRecord) {
  const records = new Map<string, UploadRecord>(initial ? [[initial.id, initial]] : []);
  const store: UploadStateStore = {
    put: (next) => { records.set(next.id, structuredClone(next)); return Promise.resolve(); },
    addPart: (id, part) => { records.get(id)?.parts.push(part); return Promise.resolve(); },
    get: (id) => Promise.resolve(records.get(id)),
    delete: (id) => { records.delete(id); return Promise.resolve(); },
  };
  return { store, records };
}

const options = (client: S3Client, store: UploadStateStore, over: Partial<Parameters<typeof resumeUpload>[0]> = {}) => ({
  client, bucket: "b", key: "dir/film (1).mp4", body: body(), pool: new RequestPool(() => 4), store, connection: { id: "c2", endpoint: "https://s3.example.test" }, record: record(), ...over,
});

describe("AC-42.3 the same file", () => {
  it("is the one with the record's name, size, modified time and samples", async () => {
    await expect(checkFile(record(), body())).resolves.toBe("same");
  });

  it.each([["another name", { name: "film2.mp4" }], ["another size", { size: SIZE - 1 }], ["another modified time", { lastModified: MODIFIED + 1000 }]])("not one with %s, and nothing is sent", async (_what, change) => {
    const { client, calls } = fake();
    const { store, records } = memoryStore(record());
    await expect(checkFile(record(), body(change))).resolves.toBe("other");
    await expect(resumeUpload(options(client, store, { body: body(change) }))).rejects.toBeInstanceOf(DifferentFileError);
    expect(calls).toEqual([]);
    expect(records.has("t1")).toBe(true);
  });

  it("never a record from before 0.2.0, which does not name its file", async () => {
    const old = record();
    delete old.file;
    await expect(checkFile(old, body())).resolves.toBe("other");
  });

  it("AC-42.15 never a record without a sample, so nothing is sent for it", async () => {
    const old = record();
    delete old.sample;
    const { client, calls } = fake();
    await expect(checkFile(old, body())).resolves.toBe("other");
    await expect(resumeUpload(options(client, memoryStore(old).store, { record: old }))).rejects.toBeInstanceOf(DifferentFileError);
    expect(calls).toEqual([]);
  });
});

describe("AC-42.14 SE-1 the samples of a file", () => {
  const middle = Math.floor((SIZE - 64 * KIB) / 2);

  it.each([
    ["the first byte", 0], ["the end of the start sample", 64 * KIB - 1],
    ["the start of the middle sample", middle], ["the end of the middle sample", middle + 64 * KIB - 1],
    ["the start of the end sample", SIZE - 64 * KIB], ["the last byte", SIZE - 1],
  ])("refuses the same name, size and time with other content at %s, and sends nothing", async (_where, changedAt) => {
    const { client, calls } = fake();
    const { store, records } = memoryStore(record());
    await expect(checkFile(record(), body({ changedAt }))).resolves.toBe("changed");
    await expect(resumeUpload(options(client, store, { body: body({ changedAt }) }))).rejects.toBeInstanceOf(DifferentFileError);
    expect(calls).toEqual([]);
    expect(records.get("t1")?.uploadId).toBe("up-old");
  });

  it("does not notice a change between the samples (the limit of SE-1)", async () => {
    await expect(checkFile(record(), body({ changedAt: MIB }))).resolves.toBe("same");
  });

  it("reads three pieces of 64 KiB, whatever the size", async () => {
    const reads: [number, number][] = [];
    const file = body();
    await sampleHash({ size: file.size, slice: (start, end) => { reads.push([start, end]); return file.slice(start, end); } });
    expect(reads).toEqual([[0, 64 * KIB], [middle, middle + 64 * KIB], [SIZE - 64 * KIB, SIZE]]);
  });

  it.each([1, 100, 64 * KIB, 100 * KIB, 192 * KIB])("covers every byte of a small file of %i bytes", async (size) => {
    const same = await sampleHash(body({ size }));
    expect(same).toMatch(/^[0-9a-f]{64}$/);
    for (const changedAt of [0, Math.floor(size / 3), Math.floor(size / 2), size - 1]) await expect(sampleHash(body({ size, changedAt }))).resolves.not.toBe(same);
  });

  it("has a hash for an empty file", async () => {
    await expect(sampleHash(body({ size: 0 }))).resolves.toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});

describe("AC-42.2 only the missing parts are sent", () => {
  it("asks the provider what it has, sends the rest to the old upload and completes with every part in order", async () => {
    const { client, calls, names, sent } = fake();
    const { store, records } = memoryStore(record());
    const progress: number[] = [];
    await expect(resumeUpload(options(client, store, { onProgress: (n) => progress.push(n) }))).resolves.toBe("resumed");
    expect(names()[0]).toBe("ListParts");
    expect(calls[0]?.input).toMatchObject({ Bucket: "b", Key: "dir/film (1).mp4", UploadId: "up-old" });
    expect(sent()).toEqual([3, 4, 5]);
    expect(names()).not.toContain("CreateMultipartUpload");
    const complete = calls.at(-1)?.input as { UploadId: string; MultipartUpload: { Parts: { PartNumber: number; ETag: string }[] } };
    expect(complete.UploadId).toBe("up-old");
    expect(complete.MultipartUpload.Parts).toEqual([1, 2].map((n) => ({ PartNumber: n, ETag: `"e${n.toString()}"` })).concat([3, 4, 5].map((n) => ({ PartNumber: n, ETag: `"sent-${n.toString()}"` }))));
    expect(progress[0]).toBe(16 * MIB);
    expect(progress.at(-1)).toBe(SIZE);
    expect(records.size).toBe(0);
  });

  it("reads every page of the list", async () => {
    const { client, calls, sent } = fake({
      ListParts: (input) => (input.PartNumberMarker === undefined ? { Parts: there(1, 2), IsTruncated: true, NextPartNumberMarker: "2" } : { Parts: there(4), IsTruncated: false }),
    });
    const noted = record({ parts: recorded(1, 2, 4) });
    await resumeUpload(options(client, memoryStore(noted).store, { record: noted }));
    expect(calls.filter((call) => call.name === "ListParts").map((call) => call.input.PartNumberMarker)).toEqual([undefined, "2"]);
    expect(sent()).toEqual([3, 5]);
  });

  it.each([["goes backwards", ["2", "1", "2", "1"]], ["stands still", ["2", "2", "2"]], ["is not a number", ["x", "y", "z"]]])("SE-8 stops reading when the marker %s", async (_what, markers) => {
    const { client, calls } = fake({
      ListParts: (_input, call) => (call > markers.length ? { Parts: [], IsTruncated: false } : { Parts: there(1), IsTruncated: true, NextPartNumberMarker: markers[call - 1] }),
    });
    await resumeUpload(options(client, memoryStore(record()).store));
    expect(calls.filter((call) => call.name === "ListParts").length).toBeLessThanOrEqual(2);
  });

  it("SE-8 stops reading once the marker is past the last part of the file", async () => {
    const { client, calls } = fake({
      ListParts: (_input, call) => (call > 20 ? { Parts: [], IsTruncated: false } : { Parts: [], IsTruncated: true, NextPartNumberMarker: String(call) }),
    });
    await resumeUpload(options(client, memoryStore(record()).store));
    expect(calls.filter((call) => call.name === "ListParts")).toHaveLength(5);
  });

  it("sends again a part of the wrong size and ignores one the file has no place for", async () => {
    const { client, calls, sent } = fake({
      ListParts: () => ({ Parts: [...there(1), { PartNumber: 2, ETag: '"short"', Size: 100 }, { PartNumber: 3, ETag: undefined, Size: 8 * MIB }, ...there(9)], IsTruncated: false }),
    });
    const noted = record({ parts: recorded(1, 2, 3, 9) });
    await resumeUpload(options(client, memoryStore(noted).store, { record: noted }));
    expect(sent()).toEqual([2, 3, 4, 5]);
    const complete = calls.at(-1)?.input as { MultipartUpload: { Parts: { PartNumber: number }[] } };
    expect(complete.MultipartUpload.Parts.map((part) => part.PartNumber)).toEqual([1, 2, 3, 4, 5]);
  });

  it("the last part may be shorter", async () => {
    const size = 17 * MIB;
    const { client, sent } = fake({ ListParts: () => ({ Parts: [...there(1, 2), { PartNumber: 3, ETag: '"e3"', Size: MIB }], IsTruncated: false }) });
    const noted = record({ size, parts: recorded(1, 2, 3) });
    await resumeUpload(options(client, memoryStore(noted).store, { record: noted, body: body({ size }) }));
    expect(sent()).toEqual([]);
  });
});

describe("AC-42.2 SE-2 a part counts only when the record and the provider agree on it", () => {
  const completed = (calls: Call[]) => (calls.at(-1)?.input as { MultipartUpload: { Parts: { PartNumber: number; ETag: string }[] } }).MultipartUpload.Parts;

  it("sends again a part whose ETag is not the one recorded, and completes with the new one", async () => {
    const { client, calls, sent } = fake({ ListParts: () => ({ Parts: [...there(1), { PartNumber: 2, ETag: '"someone-else"', Size: 8 * MIB }], IsTruncated: false }) });
    await resumeUpload(options(client, memoryStore(record()).store));
    expect(sent()).toEqual([2, 3, 4, 5]);
    expect(completed(calls)[1]).toEqual({ PartNumber: 2, ETag: '"sent-2"' });
  });

  it("sends again a part the provider lists and the record does not", async () => {
    const { client, sent } = fake({ ListParts: () => ({ Parts: there(1, 2, 3), IsTruncated: false }) });
    await resumeUpload(options(client, memoryStore(record()).store));
    expect(sent()).toEqual([3, 4, 5]);
  });

  it("sends again a recorded part the provider does not list", async () => {
    const { client, sent } = fake({ ListParts: () => ({ Parts: there(2), IsTruncated: false }) });
    await resumeUpload(options(client, memoryStore(record()).store));
    expect(sent()).toEqual([1, 3, 4, 5]);
  });

  it("reads an ETag with and without its quotes as the same", async () => {
    const { client, sent } = fake({ ListParts: () => ({ Parts: there(1, 2).map((part) => ({ ...part, ETag: part.ETag.replaceAll('"', "") })), IsTruncated: false }) });
    await resumeUpload(options(client, memoryStore(record()).store));
    expect(sent()).toEqual([3, 4, 5]);
  });
});

describe("AC-42.5 the provider no longer has the upload", () => {
  it.each(["ListParts", "UploadPart", "CompleteMultipartUpload"])("starts again from the first part when %s says so", async (command) => {
    const { client, names, sent } = fake({ [command]: (input: Record<string, unknown>) => (input.UploadId === "up-old" ? gone() : command === "UploadPart" ? { ETag: '"n"' } : {}) });
    const { store, records } = memoryStore(record());
    await expect(resumeUpload(options(client, store))).resolves.toBe("restarted");
    expect(names()).toContain("CreateMultipartUpload");
    expect(sent().filter((n) => n === 1).length).toBeGreaterThanOrEqual(1);
    expect(names().at(-1)).toBe("CompleteMultipartUpload");
    expect(records.size).toBe(0);
  });
});

describe("AC-42.13 SE-4 the connection that continues an upload", () => {
  it("is the one the record names from then on, also after a failure or a cancel that could not abort", async () => {
    const denied = () => { throw Object.assign(new Error("denied"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }); };
    const { store, records } = memoryStore(record());
    await expect(resumeUpload(options(fake({ UploadPart: denied }).client, store))).rejects.toBeDefined();
    expect(records.get("t1")?.connectionId).toBe("c2");

    const controller = new AbortController();
    const { client } = fake({
      UploadPart: () => { controller.abort(); throw Object.assign(new Error("x"), { name: "AbortError" }); },
      AbortMultipartUpload: () => { throw new TypeError("Failed to fetch"); },
    });
    const second = memoryStore(record());
    await expect(resumeUpload(options(client, second.store, { signal: controller.signal }))).rejects.toBeDefined();
    expect(second.records.get("t1")).toMatchObject({ connectionId: "c2", discard: true });
  });
});

describe("AC-41.6 AU-2 trying again after an abort that did not get through", () => {
  const first = (fail: boolean) => fake({
    UploadPart: () => { throw Object.assign(new Error("denied"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }); },
    ...(fail ? { AbortMultipartUpload: () => { throw new TypeError("Failed to fetch"); } } : {}),
  });
  const again = (client: S3Client, store: UploadStateStore, over: Partial<Parameters<typeof uploadObject>[0]> = {}) =>
    uploadObject({ client, bucket: "b", key: "dir/film (1).mp4", body: body(), pool: new RequestPool(() => 4), store, connection: { id: "c1", endpoint: "e" }, id: "t9", ...over });

  it("aborts the old upload before it creates the new one", async () => {
    const { store, records } = memoryStore();
    await expect(again(first(true).client, store)).rejects.toBeDefined();
    expect(records.get("t9")).toMatchObject({ uploadId: "up-new", discard: true });
    const { client, calls, names } = fake({ CreateMultipartUpload: () => ({ UploadId: "up-second" }) });
    await again(client, store);
    expect(names().slice(0, 2)).toEqual(["AbortMultipartUpload", "CreateMultipartUpload"]);
    expect(calls[0]?.input).toMatchObject({ Bucket: "b", Key: "dir/film (1).mp4", UploadId: "up-new" });
    expect(records.size).toBe(0);
  });

  it("starts nothing and keeps the record while that abort still fails", async () => {
    const { store, records } = memoryStore();
    await expect(again(first(true).client, store)).rejects.toBeDefined();
    const { client, names } = fake({ AbortMultipartUpload: () => { throw new TypeError("Failed to fetch"); } });
    await expect(again(client, store)).rejects.toMatchObject({ code: "network" });
    expect(names()).toEqual(["AbortMultipartUpload"]);
    expect(records.get("t9")).toMatchObject({ uploadId: "up-new", discard: true });
  });

  it("does the same for a file that is now small enough for one request", async () => {
    const { store, records } = memoryStore();
    await expect(again(first(true).client, store)).rejects.toBeDefined();
    const { client, names } = fake();
    await again(client, store, { body: body({ size: MIB }) });
    expect(names()).toEqual(["AbortMultipartUpload", "PutObject"]);
    expect(records.size).toBe(0);
  });
});

describe("AC-42.5 SE-7 a 404 that is not proof the upload is gone", () => {
  const notFound = () => { throw Object.assign(new Error("nf"), { name: "NotFound", $metadata: { httpStatusCode: 404 } }); };

  it("aborts the old upload before starting again, so none is left behind", async () => {
    const { client, calls, names } = fake({ ListParts: notFound });
    await expect(resumeUpload(options(client, memoryStore(record()).store))).resolves.toBe("restarted");
    expect(names().indexOf("AbortMultipartUpload")).toBeGreaterThan(-1);
    expect(names().indexOf("AbortMultipartUpload")).toBeLessThan(names().indexOf("CreateMultipartUpload"));
    expect(calls.find((call) => call.name === "AbortMultipartUpload")?.input).toMatchObject({ UploadId: "up-old" });
  });

  it("keeps the record and starts nothing when that abort is refused", async () => {
    const { client, names } = fake({ ListParts: notFound, AbortMultipartUpload: () => { throw new TypeError("Failed to fetch"); } });
    const { store, records } = memoryStore(record());
    await expect(resumeUpload(options(client, store))).rejects.toMatchObject({ code: "network" });
    expect(names()).not.toContain("CreateMultipartUpload");
    expect(records.get("t1")?.uploadId).toBe("up-old");
  });
});

describe("D-55 when continuing fails, or is cancelled", () => {
  it("keeps the upload and its record after a failure, so that it can be continued again", async () => {
    const { client, names } = fake({ UploadPart: () => { throw Object.assign(new Error("denied"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }); } });
    const { store, records } = memoryStore(record());
    await expect(resumeUpload(options(client, store))).rejects.toMatchObject({ code: "accessDenied" });
    expect(names()).not.toContain("AbortMultipartUpload");
    expect(records.get("t1")?.uploadId).toBe("up-old");
    expect(records.get("t1")?.discard).toBeUndefined();
  });

  it("aborts at the provider and drops the record when it is cancelled", async () => {
    const controller = new AbortController();
    const { client, names } = fake({ UploadPart: () => { controller.abort(); throw Object.assign(new Error("x"), { name: "AbortError" }); } });
    const { store, records } = memoryStore(record());
    await expect(resumeUpload(options(client, store, { signal: controller.signal }))).rejects.toMatchObject({ code: "aborted" });
    expect(names().at(-1)).toBe("AbortMultipartUpload");
    expect(records.size).toBe(0);
  });

  it("marks the record to be discarded when that abort does not get through", async () => {
    const controller = new AbortController();
    const { client } = fake({
      UploadPart: () => { controller.abort(); throw Object.assign(new Error("x"), { name: "AbortError" }); },
      AbortMultipartUpload: () => { throw new TypeError("Failed to fetch"); },
    });
    const { store, records } = memoryStore(record());
    await expect(resumeUpload(options(client, store, { signal: controller.signal }))).rejects.toMatchObject({ code: "aborted" });
    expect(records.get("t1")?.discard).toBe(true);
  });
});

describe("AC-42.1 and AC-41.3 what a first upload leaves in its record", () => {
  it("names the file and its modified time", async () => {
    const puts: UploadRecord[] = [];
    const { store } = memoryStore();
    const { client } = fake();
    await uploadObject({ client, bucket: "b", key: "k", body: body(), pool: new RequestPool(() => 4), store: { ...store, put: (next) => { puts.push(next); return store.put(next); } }, connection: { id: "c1", endpoint: "e" } });
    expect(puts[0]?.file).toEqual({ name: "film.mp4", lastModified: MODIFIED });
    expect(puts[0]?.sample).toBe(SAMPLES.get(SIZE));
  });

  it("NFR-1 holds these fields and no others: no key, passphrase or signed address", async () => {
    const puts: UploadRecord[] = [];
    const { store } = memoryStore();
    const { client } = fake();
    await uploadObject({ client, bucket: "b", key: "k", body: body(), pool: new RequestPool(() => 4), store: { ...store, put: (next) => { puts.push(structuredClone(next)); return store.put(next); } }, connection: { id: "c1", endpoint: "e" } });
    expect(Object.keys(puts[0] ?? {}).sort()).toEqual(["bucket", "connectionId", "endpoint", "file", "id", "key", "partSize", "parts", "sample", "size", "startedAt", "uploadId"]);
  });

  it("has no file when the body has no name, as a blob", async () => {
    const puts: UploadRecord[] = [];
    const { client } = fake();
    await uploadObject({ client, bucket: "b", key: "k", body: new Blob([new Uint8Array(SIZE)]), pool: new RequestPool(() => 4), store: { ...memoryStore().store, put: (next) => { puts.push(next); return Promise.resolve(); } }, connection: { id: "c1", endpoint: "e" } });
    expect(puts[0]).not.toHaveProperty("file");
  });

  it("marks a failed upload whose abort did not get through, so it is never offered again", async () => {
    const { client } = fake({
      UploadPart: () => { throw Object.assign(new Error("denied"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }); },
      AbortMultipartUpload: () => { throw new TypeError("Failed to fetch"); },
    });
    const { store, records } = memoryStore();
    await expect(uploadObject({ client, bucket: "b", key: "k", body: body(), pool: new RequestPool(() => 4), store, connection: { id: "c1", endpoint: "e" }, id: "t9" })).rejects.toBeDefined();
    expect(records.get("t9")?.discard).toBe(true);
  });
});
