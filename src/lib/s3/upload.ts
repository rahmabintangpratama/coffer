import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  ListPartsCommand,
  PutObjectCommand,
  type S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { AppError, toAppError } from "./errors";
import type { RequestPool } from "./pool";

export const MIB = 1024 * 1024;
/** Below this one PutObject; from it, multipart (technical-spec 7). */
export const MULTIPART_THRESHOLD = 16 * MIB;
export const MAX_PARTS = 10_000;
export const MAX_OBJECT_BYTES = 5 * 1024 ** 4;
const THROTTLE_RETRIES = 3;
/** The size of each of the three pieces of a file whose hash a record keeps (AC-42.14). */
export const SAMPLE_BYTES = 64 * 1024;

/** Part size: `max(8 MiB, ceil(size / 9000))` rounded up to the next MiB, which keeps the part count under 10,000. */
export function partSizeFor(size: number): number {
  return Math.max(8 * MIB, Math.ceil(Math.ceil(size / 9000) / MIB) * MIB);
}

/** What the orchestrator needs from a File: its size, a type and slices that can be read as bytes. A Blob fits. */
export interface UploadBody {
  readonly size: number;
  readonly type: string;
  /** A File's name and modified time: how the same file is known again after a reload (FR-42). A Blob has neither. */
  readonly name?: string;
  readonly lastModified?: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

/** A stored multipart upload. The shape lib/storage implements; lib/s3 only names it (src/AGENTS.md layers). */
export interface UploadRecord {
  id: string;
  connectionId: string;
  endpoint: string;
  bucket: string;
  key: string;
  uploadId: string;
  partSize: number;
  size: number;
  parts: { partNumber: number; etag: string }[];
  startedAt: string;
  /** The file being uploaded (0.2.0). A record without it is from an earlier version and cannot be continued. */
  file?: { name: string; lastModified: number };
  /** SHA-256 of three pieces of the file (`sampleHash`). A record without it cannot be continued, only discarded (AC-42.15). */
  sample?: string;
  /** Cancelled or failed, and the abort did not get through: the next load aborts it and never offers it (D-55). */
  discard?: true;
}

/** Implemented by lib/storage (the `uploads` store) and injected, so lib/storage never imports lib/s3. */
export interface UploadStateStore {
  put(record: UploadRecord): Promise<void>;
  get(id: string): Promise<UploadRecord | undefined>;
  addPart(id: string, part: { partNumber: number; etag: string }): Promise<void>;
  delete(id: string): Promise<void>;
}

export interface UploadOptions {
  client: S3Client;
  bucket: string;
  key: string;
  body: UploadBody;
  pool: RequestPool;
  store: UploadStateStore;
  /** Which connection this belongs to, and its endpoint, kept in the record so a later session can abort it. */
  connection: { id: string; endpoint: string };
  signal?: AbortSignal;
  /** Bytes finished so far; called per finished part (fetch has no upload progress). */
  onProgress?: (bytesDone: number) => void;
  /** A stable record id (a transfer id). Defaults to a random one. */
  id?: string;
  /**
   * Awaited before an upload that failed is aborted at the provider; a cancel does not wait. A page that is leaving answers
   * late or never: its requests fail first (Firefox), and the upload has to survive for the next load (AC-42.12).
   */
  beforeGiveUp?: () => Promise<void>;
}

const randomId = () => crypto.randomUUID();
const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); reject(Object.assign(new Error("aborted"), { name: "AbortError" })); }, { once: true });
  });

/** Run a request; on throttling halve the pool for a while and try again, a few times. */
async function withThrottleRetry<T>(pool: RequestPool, signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      const app = toAppError(error);
      if (app.code !== "throttled" || attempt >= THROTTLE_RETRIES - 1) throw app;
      pool.throttle();
      await wait(500 * 2 ** attempt, signal);
    }
  }
}

/**
 * Upload one object (ADR-009, technical-spec 7). Below 16 MiB: one PutObject.
 * From 16 MiB: CreateMultipartUpload, the record is stored before the first
 * part, parts go through the shared pool, then CompleteMultipartUpload with the
 * parts sorted. Any failure or cancel aborts the multipart upload at the
 * provider; if that abort fails the record stays, marked, so the next load retries it. A page that closes in the middle
 * leaves the record unmarked: it can be continued (`resumeUpload`).
 */
export async function uploadObject(options: UploadOptions): Promise<void> {
  const { client, bucket, key, body, pool, store, signal } = options;
  if (body.size > MAX_OBJECT_BYTES) throw new AppError("quota");
  const abortOption = signal ? { abortSignal: signal } : undefined;

  // A record under this id is an earlier try whose abort did not get through. The new record would replace it, and with
  // it the only way to end that upload, so it is aborted first; while that fails, nothing is started (AU-2).
  const earlier = options.id === undefined ? undefined : await store.get(options.id);
  if (earlier) {
    await abortUpload(client, earlier);
    await store.delete(earlier.id);
  }

  if (body.size < MULTIPART_THRESHOLD) {
    try {
      await pool.run(
        async () => {
          const bytes = new Uint8Array(await body.slice(0, body.size).arrayBuffer());
          await withThrottleRetry(pool, signal, () =>
            client.send(
              // ContentLength is explicit: many providers reject a PutObject without it, and the SDK only fills it in for a non-empty body.
              new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentLength: bytes.byteLength, ...(body.type === "" ? {} : { ContentType: body.type }) }),
              abortOption,
            ),
          );
        },
        signal,
      );
      options.onProgress?.(body.size);
      return;
    } catch (error) {
      throw toAppError(error);
    }
  }

  const partSize = partSizeFor(body.size);
  const count = Math.ceil(body.size / partSize);
  if (count > MAX_PARTS) throw new AppError("unsupported");

  let uploadId: string;
  let sample: string;
  try {
    // Before anything exists at the provider, so a file that cannot be read leaves nothing behind.
    sample = await sampleHash(body);
    const created = await client.send(
      new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ...(body.type === "" ? {} : { ContentType: body.type }) }),
      abortOption,
    );
    if (created.UploadId === undefined) throw new AppError("unsupported");
    uploadId = created.UploadId;
  } catch (error) {
    throw toAppError(error);
  }

  const record: UploadRecord = {
    sample,
    id: options.id ?? randomId(),
    connectionId: options.connection.id,
    endpoint: options.connection.endpoint,
    bucket,
    key,
    uploadId,
    partSize,
    size: body.size,
    parts: [],
    startedAt: new Date().toISOString(),
    ...(body.name === undefined || body.lastModified === undefined ? {} : { file: { name: body.name, lastModified: body.lastModified } }),
  };

  // The record exists before the first part, so a crash at any later point leaves something that can be aborted.
  try {
    await store.put(record);
  } catch (error) {
    await abortUpload(client, { bucket, key, uploadId }).catch(() => undefined);
    throw toAppError(error);
  }

  const stop = follow(signal);
  const done: CompletedPart[] = [];
  try {
    await sendParts({ options, uploadId, partSize, numbers: range(count), done, bytesDone: 0, inner: stop.controller, recordId: record.id });
    await complete(client, { bucket, key, uploadId }, done, abortOption);
    await store.delete(record.id);
  } catch (error) {
    stop.controller.abort();
    if (!signal?.aborted) await options.beforeGiveUp?.();
    // Parts may still be in flight; none of them matters once the upload is aborted below.
    await giveUp(client, store, record);
    throw signal?.aborted ? new AppError("aborted") : toAppError(error);
  } finally {
    stop.release();
  }
}

interface CompletedPart { PartNumber: number; ETag: string }

const range = (count: number): number[] => Array.from({ length: count }, (_, index) => index + 1);

/** One controller that stops the parts as soon as one fails, and follows the caller's signal. */
function follow(signal: AbortSignal | undefined): { controller: AbortController; release: () => void } {
  const controller = new AbortController();
  const onAbort = () => { controller.abort(); };
  if (signal?.aborted) controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  return { controller, release: () => { signal?.removeEventListener("abort", onAbort); } };
}

/** Send the named parts through the shared pool, noting each in the record. `bytesDone` is what the provider already has. */
async function sendParts(send: { options: UploadOptions; uploadId: string; partSize: number; numbers: readonly number[]; done: CompletedPart[]; bytesDone: number; inner: AbortController; recordId: string }): Promise<void> {
  const { options, uploadId, partSize, numbers, done, inner, recordId } = send;
  const { client, bucket, key, body, pool, store } = options;
  let bytesDone = send.bytesDone;
  await Promise.all(
    numbers.map((partNumber) => {
      const start = (partNumber - 1) * partSize;
      const end = Math.min(start + partSize, body.size);
      return pool
        .run(async () => {
          const bytes = new Uint8Array(await body.slice(start, end).arrayBuffer());
          const response = await withThrottleRetry(pool, inner.signal, () =>
            client.send(
              new UploadPartCommand({ Bucket: bucket, Key: key, UploadId: uploadId, PartNumber: partNumber, Body: bytes, ContentLength: bytes.byteLength }),
              { abortSignal: inner.signal },
            ),
          );
          // Without the ETag the upload cannot be completed; a CORS rule that does not expose it is the usual cause.
          if (response.ETag === undefined) throw new AppError("cors");
          done.push({ PartNumber: partNumber, ETag: response.ETag });
          await store.addPart(recordId, { partNumber, etag: response.ETag });
          bytesDone += end - start;
          options.onProgress?.(bytesDone);
        }, inner.signal)
        .catch((error: unknown) => {
          inner.abort();
          throw error;
        });
    }),
  );
}

async function complete(client: S3Client, target: { bucket: string; key: string; uploadId: string }, done: CompletedPart[], abortOption: { abortSignal: AbortSignal } | undefined): Promise<void> {
  const parts = [...done].sort((a, b) => a.PartNumber - b.PartNumber);
  await client.send(
    new CompleteMultipartUploadCommand({ Bucket: target.bucket, Key: target.key, UploadId: target.uploadId, MultipartUpload: { Parts: parts } }),
    abortOption,
  );
}

/** Abort an upload that was cancelled or has failed. If the abort does not get through, the record says so for the next load. */
async function giveUp(client: S3Client, store: UploadStateStore, record: UploadRecord): Promise<void> {
  try {
    await abortUpload(client, record);
    await store.delete(record.id);
  } catch {
    // The next load retries the abort (technical-spec 7). A storage failure here leaves the record as it was.
    await store.put({ ...record, discard: true }).catch(() => undefined);
  }
}

/** A file chosen to continue an upload that is not the one the record was made from. Nothing is sent. */
export class DifferentFileError extends Error {
  constructor() {
    super("not the file of this upload");
    this.name = "DifferentFileError";
  }
}

/**
 * SHA-256, in hex, over three pieces of a file joined: the first, the middle and the last 64 KiB. A smaller file gives
 * shorter or overlapping pieces, which up to 192 KiB cover all of it. It tells apart files that share a name, size and
 * modified time (SE-1). A change between the pieces is not noticed.
 */
export async function sampleHash(body: Pick<UploadBody, "size" | "slice">): Promise<string> {
  const length = Math.min(SAMPLE_BYTES, body.size);
  const starts = [0, Math.floor((body.size - length) / 2), body.size - length];
  const pieces: Uint8Array[] = [];
  for (const start of starts) pieces.push(new Uint8Array(await body.slice(start, start + length).arrayBuffer()));
  const joined = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.byteLength, 0));
  let offset = 0;
  for (const piece of pieces) {
    joined.set(piece, offset);
    offset += piece.byteLength;
  }
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", joined)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Whether a chosen file may continue an upload (FR-42): the record's name, size and modified time (`"other"` when one
 * differs, or the record cannot say), and then the same sample (`"changed"` when it differs).
 */
export async function checkFile(record: Pick<UploadRecord, "size" | "file" | "sample">, file: Pick<UploadBody, "size" | "name" | "lastModified" | "slice">): Promise<"same" | "other" | "changed"> {
  if (record.file === undefined || record.sample === undefined) return "other";
  if (file.size !== record.size || file.name !== record.file.name || file.lastModified !== record.file.lastModified) return "other";
  return (await sampleHash(file)) === record.sample ? "same" : "changed";
}

/**
 * The parts the provider has for an upload, page by page, up to the file's last part. Reading goes on only while the
 * marker rises, so a list that loops ends after at most one request per part; what was not read is sent again.
 */
async function listedParts(client: S3Client, record: UploadRecord, count: number, signal: AbortSignal): Promise<{ number: number; size: number; etag: string }[]> {
  const parts: { number: number; size: number; etag: string }[] = [];
  let marker: string | undefined;
  let reached = 0;
  for (;;) {
    const page = await client.send(
      new ListPartsCommand({ Bucket: record.bucket, Key: record.key, UploadId: record.uploadId, ...(marker === undefined ? {} : { PartNumberMarker: marker }) }),
      { abortSignal: signal },
    );
    for (const part of page.Parts ?? []) if (part.PartNumber !== undefined && part.ETag !== undefined) parts.push({ number: part.PartNumber, size: part.Size ?? -1, etag: part.ETag });
    const next = Number(page.NextPartNumberMarker);
    if (page.IsTruncated !== true || !Number.isInteger(next) || next <= reached || next >= count) return parts;
    reached = next;
    marker = page.NextPartNumberMarker;
  }
}

/** An ETag without its quotes: a header carries them, and a provider's list may not. */
const bare = (etag: string): string => etag.replace(/^"|"$/g, "");

/**
 * Continue an upload that a reload cut off (FR-42, D-55, D-57). The caller holds the upload's Web Lock. A part counts as
 * there only when the provider lists it with a number inside the file, the expected size and the ETag this browser
 * recorded when it sent it; every other part is sent again, so the object is never completed with a part of unknown
 * origin. If the provider no longer has the upload, the file is uploaded from the start (`"restarted"`). A failure keeps the
 * upload and its record, so that it can be continued; a cancel aborts both.
 */
export async function resumeUpload(options: UploadOptions & { record: UploadRecord; onRestart?: () => void }): Promise<"resumed" | "restarted"> {
  const { client, body, store, signal, record } = options;
  if ((await checkFile(record, body)) !== "same") throw new DifferentFileError();
  const { bucket, key, uploadId, partSize } = record;
  const target = { ...options, bucket, key, id: record.id };
  const count = Math.ceil(body.size / partSize);
  const sizeOf = (number: number) => Math.min(partSize, body.size - (number - 1) * partSize);

  // The connection that continues an upload owns it from here on, so that removing it ends the upload too (SE-4).
  const claimed: UploadRecord = { ...record, connectionId: options.connection.id };
  const stop = follow(signal);
  try {
    const noted = new Map(record.parts.map((part) => [part.partNumber, bare(part.etag)]));
    const there = new Map<number, string>();
    for (const part of await listedParts(client, record, count, stop.controller.signal)) {
      if (part.number >= 1 && part.number <= count && part.size === sizeOf(part.number) && noted.get(part.number) === bare(part.etag)) there.set(part.number, part.etag);
    }
    const done: CompletedPart[] = [...there].map(([number, etag]) => ({ PartNumber: number, ETag: etag }));
    claimed.parts = done.map((part) => ({ partNumber: part.PartNumber, etag: part.ETag }));
    await store.put({ ...claimed });
    const bytesDone = done.reduce((sum, part) => sum + sizeOf(part.PartNumber), 0);
    options.onProgress?.(bytesDone);
    await sendParts({ options: target, uploadId, partSize, numbers: range(count).filter((number) => !there.has(number)), done, bytesDone, inner: stop.controller, recordId: record.id });
    await complete(client, record, done, signal ? { abortSignal: signal } : undefined);
    await store.delete(record.id);
    return "resumed";
  } catch (error) {
    stop.controller.abort();
    if (signal?.aborted) {
      await giveUp(client, store, claimed);
      throw new AppError("aborted");
    }
    if (toAppError(error).code !== "noSuchKey") throw toAppError(error);
  } finally {
    stop.release();
  }
  // A 404 from a proxy or a wrong address reads the same as a lost upload. The abort counts "already gone" as done, and
  // anything else keeps the record, so no upload is left behind at the provider (SE-7).
  await abortUpload(client, record);
  await store.delete(record.id);
  options.onProgress?.(0);
  // Said before the new upload starts: from here on this is a first upload, whose record the caller must not look for.
  options.onRestart?.();
  await uploadObject(target);
  return "restarted";
}

/**
 * Abort a multipart upload at the provider. An upload that is already gone counts
 * as aborted. Used on cancel, on failure, on Discard and by the app on load (FR-42).
 */
export async function abortUpload(client: S3Client, target: { bucket: string; key: string; uploadId: string }): Promise<void> {
  try {
    await client.send(new AbortMultipartUploadCommand({ Bucket: target.bucket, Key: target.key, UploadId: target.uploadId }));
  } catch (error) {
    const app = toAppError(error);
    if (app.code === "noSuchKey") return;
    throw app;
  }
}
