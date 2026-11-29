import { getPreset, resolveAddressing } from "@/lib/providers";
import { type Lease, vault } from "@/lib/storage/vault";
import type { ConnectionSummary, Credentials } from "@/lib/types";
import { createClient } from "./client";
import type { S3Client } from "@aws-sdk/client-s3";

// One client per connection (technical-spec 6.1), built on first use after connect, and one without retries for reading ahead.
const clients = new Map<string, S3Client>();
const readers = new Map<string, S3Client>();

function cached(from: Map<string, S3Client>, connection: ConnectionSummary, extra: { maxAttempts?: number } = {}): S3Client {
  const existing = from.get(connection.id);
  if (existing) return existing;
  const created = createClient({ ...settingsOf(connection), ...extra, credentials: () => currentKeys(connection.id) });
  from.set(connection.id, created);
  return created;
}

/** The client for a connection. Its credentials are read from the vault per request, so a lock stops it. */
export const clientFor = (connection: ConnectionSummary): S3Client => cached(clients, connection);

/** The client for reading a listing ahead (AC-23.15): one try per request, so the request budget counts what is sent. */
export const readAheadClientFor = (connection: ConnectionSummary): S3Client => cached(readers, connection, { maxAttempts: 1 });

/**
 * The keys for one request, read from the vault each time. The SDK remembers a credentials function's answer unless it carries
 * an expiration, and a client that remembered the keys would go on signing after a lock. An expiration inside the SDK's refresh
 * window makes it ask again for every request, so a lock stops the client at once.
 */
const currentKeys = async (connectionId: string): Promise<Credentials & { expiration: Date }> => ({
  ...(await vault.credentialsFor(connectionId)),
  expiration: new Date(Date.now() + 1000),
});

const settingsOf = (connection: ConnectionSummary) => ({
  endpoint: connection.endpoint,
  region: connection.region,
  forcePathStyle: resolveAddressing(getPreset(connection.providerId), connection.endpoint, connection.bucket, connection.addressingStyle).forcePathStyle,
});

/**
 * Run a transfer on a credential lease (C-27, technical-spec 9): a private copy of the keys and a dedicated client, both
 * dropped when the task ends. A lock leaves them alone, so the transfer finishes; "Stop transfers and lock" and Forget
 * abort `lease.signal`. With `wait`, a transfer that starts while locked waits for the unlock instead of failing.
 */
export async function withLeasedClient<T>(
  connection: ConnectionSummary,
  task: (client: S3Client, lease: Lease) => Promise<T>,
  options: { wait?: boolean; signal?: AbortSignal } = {},
): Promise<T> {
  const lease = options.wait === true ? await vault.leaseWhenUnlocked(connection.id, options.signal) : vault.lease(connection.id);
  const client = createClient({ ...settingsOf(connection), credentials: lease.credentials });
  try {
    return await task(client, lease);
  } finally {
    client.destroy();
    lease.release();
  }
}

// A lock drops the keys, so a client that outlives them is destroyed with them.
vault.onLock(() => {
  for (const from of [clients, readers]) {
    for (const client of from.values()) client.destroy();
    from.clear();
  }
});
