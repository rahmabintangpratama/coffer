import { ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { toAppError } from "./errors";
import { decodeS3Key, mayBeEncoded } from "./keys";
import { PAGE_SIZE } from "./list";

export interface ObjectInfo {
  key: string;
  size: number;
  etag: string;
  /** ISO 8601, set by a listing; "" when the provider sends none. */
  lastModified?: string;
}

/** A listing that was asked to stop after some pages and had more. */
export class TooManyPagesError extends Error {
  constructor() {
    super("too many pages");
    this.name = "TooManyPagesError";
  }
}

/**
 * Every object under a prefix, in key order, a page of up to 1,000 at a time, with no
 * delimiter (technical-spec 6.2 folder operations). `startAfter` resumes after a key
 * (the journal cursor). Keys are requested URL-encoded and decoded here; a provider
 * that rejects the parameter is retried once without it.
 */
export async function* listUnder(client: S3Client, options: { bucket: string; prefix: string; startAfter?: string | undefined; signal?: AbortSignal | undefined; /** Stop with TooManyPagesError instead of asking for one page more than this. */ maxPages?: number; /** Called before each request is sent. */ onRequest?: () => void }): AsyncGenerator<ObjectInfo[]> {
  let token: string | undefined;
  let pages = 0;
  let encode = true;
  for (;;) {
    const send = (useEncoding: boolean) => {
      options.onRequest?.();
      return client.send(
        new ListObjectsV2Command({
          Bucket: options.bucket,
          Prefix: options.prefix,
          MaxKeys: PAGE_SIZE,
          ...(useEncoding ? { EncodingType: "url" as const } : {}),
          ...(token === undefined ? (options.startAfter === undefined ? {} : { StartAfter: options.startAfter }) : { ContinuationToken: token }),
        }),
        options.signal ? { abortSignal: options.signal } : undefined,
      );
    };
    let response;
    try {
      response = await send(encode);
    } catch (error) {
      const name = typeof error === "object" && error !== null && "name" in error ? String((error).name) : "";
      if (!encode || !["InvalidArgument", "InvalidRequest", "NotImplemented", "XNotImplemented"].includes(name)) throw toAppError(error);
      encode = false;
      try {
        response = await send(false);
      } catch (retry) {
        throw toAppError(retry);
      }
    }
    if (encode && response.EncodingType !== "url" && mayBeEncoded((response.Contents ?? []).map((object) => object.Key))) {
      encode = false;
      try {
        response = await send(false);
      } catch (retry) {
        throw toAppError(retry);
      }
    }
    const decode = encode ? decodeS3Key : (value: string) => value;
    const page = (response.Contents ?? []).flatMap((object) =>
      object.Key === undefined ? [] : [{ key: decode(object.Key), size: object.Size ?? 0, etag: (object.ETag ?? "").replaceAll('"', ""), lastModified: object.LastModified?.toISOString() ?? "" }],
    );
    if (page.length > 0) yield page;
    if (response.IsTruncated !== true || response.NextContinuationToken === undefined) return;
    token = response.NextContinuationToken;
    pages += 1;
    if (pages === options.maxPages) throw new TooManyPagesError();
  }
}

/** How many objects are under a prefix (the plan's total), counted by listing. */
export async function countUnder(client: S3Client, options: { bucket: string; prefix: string; signal?: AbortSignal | undefined }): Promise<number> {
  let total = 0;
  for await (const page of listUnder(client, options)) total += page.length;
  return total;
}
