import type { ConnectionProfile, ConnectionSummary, Credentials } from "@/lib/types";
import { connectionStore } from "./connection-store";
import { assertSealed, bindingOf, deriveKey, KDF_ITERATIONS, type KdfParams, needsRehash, newKdfParams, open, paramsOf, passphraseProblem, type SealedCredentials, seal, toBase64Url, WrongPassphraseError } from "./crypto";
import { setSavedHint } from "./hint";
import { webLocksAvailable, withVaultLock } from "./locks";

/**
 * The only place decrypted credentials live (ADR-005). Memory-only connections keep their keys in `secrets` and lose
 * them on reload. Saved connections are sealed in IndexedDB; unlocking derives the key once from the passphrase and
 * caches it here as a non-extractable `CryptoKey`. Nothing outside this file keeps a key: callers get a copy per
 * request through `credentialsFor`, or a private lease for a running transfer.
 *
 * Neither the key nor the credentials are ever written to storage, logged, or posted to another tab.
 */

/** Thrown when a connection's keys are not available (locked, forgotten or never added). */
export class LockedError extends Error {
  constructor() {
    super("locked");
    this.name = "LockedError";
  }
}

/** The passphrase did not open the saved connections; a record in storage that is not one of ours. */
export { InvalidRecordError, WrongPassphraseError } from "./crypto";
export { RecordsChangedError } from "./connection-store";

/** The passphrase opens some saved connections and not others, so they cannot all be sealed again. */
export class UnreadableRecordError extends Error {
  /** The ones that did not open, as summaries: no sealed record and no key. */
  readonly connections: readonly ConnectionSummary[];
  constructor(connections: readonly ConnectionSummary[]) {
    super("a saved connection cannot be opened");
    this.name = "UnreadableRecordError";
    this.connections = connections;
  }
}

/** A first passphrase under the minimum (C-34): saving is blocked here as well as in the form. */
export class WeakPassphraseError extends Error {
  constructor() {
    super("passphrase too short");
    this.name = "WeakPassphraseError";
  }
}

/** Other tabs cannot be kept out, so the change of passphrase is not started (AC-101.5). */
export class LocksUnavailableError extends Error {
  constructor() {
    super("web locks unavailable");
    this.name = "LocksUnavailableError";
  }
}

const secrets = new Map<string, Credentials>();
/**
 * Ids of connections known to be saved in this tab. Not secret, and kept across a lock: a transfer that holds a lease
 * still writes rows, which say that their connection was saved (AC-45.6).
 */
const savedIds = new Set<string>();
let cachedKey: CryptoKey | null = null;
let cachedParams: KdfParams | null = null;

/**
 * Counts locks. Unlock and save wait on key derivation for about half a second; a lock or Forget that lands in that
 * window must win, so each of them checks that no lock happened since it began before it keeps a key (M10 audit).
 */
let lockEpoch = 0;
/** Set by `close`: this page may not hold keys again. */
let closed = false;
const assertNotLocked = (started: number): void => {
  if (lockEpoch !== started) throw new LockedError();
};

/**
 * Where a change of passphrase is (AC-101.10). A lock before the swap stops it, and that is noted, in memory only, for
 * the Unlock screen to say until the next unlock. A lock once the swap has started lets it finish: nothing to say.
 */
let changing: "no" | "beforeSwap" | "swapping" = "no";
let changeInterrupted = false;

const lockListeners = new Set<() => void>();
const unlockListeners = new Set<() => void>();
const emit = (listeners: Set<() => void>) => {
  listeners.forEach((listener) => {
    listener();
  });
};

const copy = (credentials: Credentials): Credentials => ({
  accessKeyId: credentials.accessKeyId,
  secretAccessKey: credentials.secretAccessKey,
  ...(credentials.sessionToken === undefined ? {} : { sessionToken: credentials.sessionToken }),
});

const sealedOf = (profile: ConnectionProfile): SealedCredentials => {
  const { credentials } = profile;
  if (credentials.storage !== "encrypted") throw new Error("not an encrypted profile");
  const sealed: SealedCredentials = { v: credentials.v, cipher: credentials.cipher, kdf: credentials.kdf, iterations: credentials.iterations, salt: credentials.salt, iv: credentials.iv, data: credentials.data };
  assertSealed(sealed);
  return sealed;
};

/** The profile without its sealed record: what the rest of the app may hold. */
const summaryOf = (profile: ConnectionProfile): ConnectionSummary => Object.fromEntries(Object.entries(profile).filter(([field]) => field !== "credentials")) as ConnectionSummary;

/** A running transfer's private copy of the keys (C-27). It survives a lock and ends with the transfer. */
export interface Lease {
  readonly connectionId: string;
  readonly credentials: Credentials;
  /** Aborts when "Stop transfers and lock" or Forget stops the leases. */
  readonly signal: AbortSignal;
  release: () => void;
}

interface Waiter {
  connectionId: string;
  resolve: (lease: Lease) => void;
  reject: (error: Error) => void;
  signal: AbortSignal | undefined;
  onAbort: () => void;
}

const leases = new Set<{ lease: Lease; controller: AbortController }>();
const waiters = new Set<Waiter>();
const leaseListeners = new Set<() => void>();

const abortError = () => new DOMException("aborted", "AbortError");

function makeLease(connectionId: string): Lease {
  const source = secrets.get(connectionId);
  if (!source) throw new LockedError();
  const controller = new AbortController();
  const entry = { controller, lease: undefined as unknown as Lease };
  const lease: Lease = {
    connectionId,
    credentials: copy(source),
    signal: controller.signal,
    release: () => {
      if (leases.delete(entry)) emit(leaseListeners);
    },
  };
  entry.lease = lease;
  leases.add(entry);
  emit(leaseListeners);
  return lease;
}

function serveWaiters(): void {
  for (const waiter of [...waiters]) {
    if (!secrets.has(waiter.connectionId)) continue;
    waiters.delete(waiter);
    waiter.signal?.removeEventListener("abort", waiter.onAbort);
    waiter.resolve(makeLease(waiter.connectionId));
  }
}

/** Adopt a key that opened the first record: open every record with it, keep the keys and the key. */
async function adopt(key: CryptoKey, params: KdfParams, profiles: readonly ConnectionProfile[], started: number): Promise<ConnectionSummary[]> {
  const opened = new Map<string, Credentials>();
  const readable: ConnectionProfile[] = [];
  for (const profile of profiles) {
    try {
      opened.set(profile.id, await open(key, bindingOf(profile), sealedOf(profile)));
      readable.push(profile);
      savedIds.add(profile.id);
    } catch {
      // A record made under another salt cannot be opened with this key; it stays in the store, locked.
    }
  }
  assertNotLocked(started);
  for (const [id, credentials] of opened) secrets.set(id, credentials);
  cachedKey = key;
  cachedParams = params;
  changeInterrupted = false;
  emit(unlockListeners);
  serveWaiters();
  return readable.map(summaryOf);
}

/**
 * A key kept from before another tab changed the passphrase must not write: its record would be one the new passphrase
 * cannot open. If no stored record shares its salt, the tab locks.
 */
async function assertCurrentKey(): Promise<void> {
  const params = cachedParams;
  if (!cachedKey || !params) return;
  const existing = await connectionStore.list();
  const salt = toBase64Url(params.salt);
  if (existing.length === 0 || existing.some((profile) => sealedOf(profile).salt === salt)) return;
  vault.lock();
  throw new LockedError();
}

/** `save`, holding the vault lock. `started` is the lock count when the call was made. */
async function saveRecord(started: number, summary: ConnectionSummary, passphrase: string | undefined, from: string): Promise<void> {
  const credentials = secrets.get(from);
  if (!credentials) throw new LockedError();
  await assertCurrentKey();
  let key = cachedKey;
  let params = cachedParams;
  if (!key || !params) {
    if (passphrase === undefined) throw new LockedError();
    const existing = await connectionStore.list();
    const first = existing[0];
    if (first) {
      params = paramsOf(sealedOf(first));
      key = await deriveKey(passphrase, params);
      // Throws WrongPassphraseError when it is not the passphrase of the saved connections.
      await open(key, bindingOf(first), sealedOf(first));
      await adopt(key, params, existing, started);
    } else {
      if (passphraseProblem(passphrase) !== null) throw new WeakPassphraseError();
      params = newKdfParams();
      key = await deriveKey(passphrase, params);
      assertNotLocked(started);
      cachedKey = key;
      cachedParams = params;
      emit(unlockListeners);
    }
  }
  const sealed = await seal(key, bindingOf(summary), credentials, params);
  assertNotLocked(started);
  const profile: ConnectionProfile = { ...summary, lastUsedAt: new Date().toISOString(), credentials: { storage: "encrypted", ...sealed } };
  await connectionStore.put(profile);
  savedIds.add(profile.id);
  setSavedHint(true);
  // Keys tested under another id (Edit connection) take this id only once the record is written: a failed save changes nothing.
  if (from !== summary.id) {
    assertNotLocked(started);
    secrets.set(summary.id, copy(credentials));
    secrets.delete(from);
  }
}

/** `unlock`, holding the vault lock. */
async function openRecords(started: number, passphrase: string): Promise<ConnectionSummary[]> {
  const profiles = await connectionStore.list();
  const first = profiles[0];
  if (!first) return [];
  const sealed = sealedOf(first);
  const params = paramsOf(sealed);
  const key = await deriveKey(passphrase, params);
  await open(key, bindingOf(first), sealed);
  if (!needsRehash(sealed)) return adopt(key, params, profiles, started);
  // Sealed below the current work factor: open every record with the old key, seal each again under a fresh salt.
  const freshParams = newKdfParams();
  const freshKey = await deriveKey(passphrase, freshParams);
  const rewritten: ConnectionProfile[] = [];
  for (const profile of profiles) {
    let credentials;
    try {
      credentials = await open(key, bindingOf(profile), sealedOf(profile));
    } catch {
      // A record under another salt cannot be opened with this key; it is left as it is.
      rewritten.push(profile);
      continue;
    }
    rewritten.push({ ...profile, credentials: { storage: "encrypted", ...(await seal(freshKey, bindingOf(profile), credentials, freshParams)) } });
  }
  assertNotLocked(started);
  // One transaction: all records move to the new salt together or none does.
  await connectionStore.swap(profiles, rewritten);
  return adopt(freshKey, freshParams, rewritten, started);
}

/** `changePassphrase`, holding the vault lock. */
async function resealAll(started: number, current: string, next: string): Promise<void> {
  const profiles = await connectionStore.list();
  if (profiles.length === 0) throw new LockedError();
  const oldKeys = new Map<string, CryptoKey>();
  const opened: { profile: ConnectionProfile; credentials: Credentials }[] = [];
  for (const profile of profiles) {
    const sealed = sealedOf(profile);
    const id = `${sealed.salt}:${sealed.iterations.toString()}`;
    const key = oldKeys.get(id) ?? (await deriveKey(current, paramsOf(sealed)));
    oldKeys.set(id, key);
    try {
      opened.push({ profile, credentials: await open(key, bindingOf(profile), sealed) });
    } catch (error) {
      if (!(error instanceof WrongPassphraseError)) throw error;
      // Counted below: one that opens and one that does not are different problems from a wrong passphrase.
    }
  }
  if (opened.length === 0) throw new WrongPassphraseError();
  if (opened.length < profiles.length) throw new UnreadableRecordError(profiles.filter((profile) => !opened.some((item) => item.profile === profile)).map(summaryOf));
  // Never weaker than what it replaces (ADR-005).
  const params = newKdfParams(Math.max(KDF_ITERATIONS, ...profiles.map((profile) => sealedOf(profile).iterations)));
  const key = await deriveKey(next, params);
  const rewritten: ConnectionProfile[] = [];
  for (const { profile, credentials } of opened) {
    const sealed = await seal(key, bindingOf(profile), credentials, params);
    // Read back before anything is replaced. A failure here is not about the passphrase that was typed.
    await open(key, bindingOf(profile), sealed).catch(() => {
      throw new Error("a new record did not read back");
    });
    rewritten.push({ ...profile, credentials: { storage: "encrypted", ...sealed } });
  }
  assertNotLocked(started);
  changing = "swapping";
  await connectionStore.swap(profiles, rewritten);
  // The new key takes the old one's place only in a vault that is still open; changing the passphrase unlocks nothing.
  if (lockEpoch === started && cachedKey) {
    cachedKey = key;
    cachedParams = params;
  }
}

export const vault = {
  /** Keep the keys for a connection (a copy). */
  put(connectionId: string, credentials: Credentials): void {
    if (closed) return;
    secrets.set(connectionId, copy(credentials));
    serveWaiters();
  },

  has(connectionId: string): boolean {
    return secrets.has(connectionId);
  },

  /** Whether the connection signs with a session token. Tells the Share dialog about the cap without handing out the token. */
  hasSessionToken(connectionId: string): boolean {
    return secrets.get(connectionId)?.sessionToken !== undefined;
  },

  /** The keys for one request. Rejects with LockedError when they are not there. */
  credentialsFor(connectionId: string): Promise<Credentials> {
    const credentials = secrets.get(connectionId);
    return credentials ? Promise.resolve(copy(credentials)) : Promise.reject(new LockedError());
  },

  forget(connectionId: string): void {
    secrets.delete(connectionId);
  },

  /** True while a passphrase has been entered in this tab and the saved connections are open. */
  isUnlocked(): boolean {
    return cachedKey !== null;
  },

  /** Summaries of the saved connections (never their keys), for Unlock, the switcher and Settings. */
  async saved(): Promise<ConnectionSummary[]> {
    return (await connectionStore.list()).map(summaryOf);
  },

  async savedCount(): Promise<number> {
    return connectionStore.count();
  },

  /**
   * Save a connection that is in memory. The first save sets the passphrase. Later saves reuse the cached key while
   * unlocked; when locked the passphrase must open the existing records first, so one passphrase protects all.
   * `from` names the in-memory keys to seal when they are held under another id than the record's.
   */
  async save(summary: ConnectionSummary, passphrase?: string, from: string = summary.id): Promise<void> {
    const started = lockEpoch;
    await withVaultLock(() => saveRecord(started, summary, passphrase, from));
  },

  /**
   * Open the saved connections with the passphrase. Rejects with WrongPassphraseError when it does not match. A
   * record made below the current work factor is sealed again under a fresh salt (ADR-005).
   */
  async unlock(passphrase: string): Promise<ConnectionSummary[]> {
    const started = lockEpoch;
    return withVaultLock(() => openRecords(started, passphrase));
  },

  /**
   * Seal every saved connection again under a new passphrase (FR-101, C-73). Other tabs wait while it runs, and it is
   * refused where they cannot be made to. All records
   * are made and checked in memory, then swapped in one transaction; until that commits the old passphrase works, and a
   * lock that arrives first stops it. Neither passphrase is kept. The caller tells the other tabs to lock.
   */
  async changePassphrase(current: string, next: string): Promise<void> {
    if (!webLocksAvailable()) throw new LocksUnavailableError();
    if (passphraseProblem(next) !== null) throw new WeakPassphraseError();
    const started = lockEpoch;
    changing = "beforeSwap";
    changeInterrupted = false;
    try {
      await withVaultLock(() => resealAll(started, current, next));
    } finally {
      changing = "no";
    }
  },

  /** Note which saved connection was used last, so Unlock opens the same one next time. */
  async touch(connectionId: string): Promise<void> {
    await withVaultLock(async () => {
      const profile = await connectionStore.get(connectionId);
      if (profile) await connectionStore.put({ ...profile, lastUsedAt: new Date().toISOString() });
    });
  },

  /**
   * The secret key of a saved connection, for Show secret key (FR-102). The passphrase is derived again for this
   * one call: the cached key is not used, so proving presence means typing it. The result is for display only.
   */
  async reveal(connectionId: string, passphrase: string): Promise<string> {
    const profile = await connectionStore.get(connectionId);
    if (!profile) throw new LockedError();
    const sealed = sealedOf(profile);
    const credentials = await open(await deriveKey(passphrase, paramsOf(sealed)), bindingOf(profile), sealed);
    return credentials.secretAccessKey;
  },

  /** Delete one saved connection and its keys (AC-11.4). Others stay. */
  async remove(connectionId: string): Promise<void> {
    await withVaultLock(async () => {
      await connectionStore.delete(connectionId);
      secrets.delete(connectionId);
      savedIds.delete(connectionId);
      if ((await connectionStore.count()) === 0) {
        setSavedHint(false);
        cachedKey = null;
        cachedParams = null;
      }
    });
  },

  /** Drop the key and every key held here, then tell listeners. Running leases are left alone (C-27). */
  lock(): void {
    lockEpoch += 1;
    if (changing === "beforeSwap") changeInterrupted = true;
    secrets.clear();
    cachedKey = null;
    cachedParams = null;
    emit(lockListeners);
  },

  /**
   * For a tab that cannot hear Lock and Forget from the others (AC-9.10): drop every key, end every transfer, and keep
   * none from now on, so that nothing still under way leaves keys behind. Only a reload undoes it.
   */
  close(): void {
    closed = true;
    vault.lock();
    vault.stopLeases({ includeWaiting: true });
  },

  /** Whether the connection was saved when this tab last knew (AC-45.6). A memory-only connection is not. */
  isSaved(connectionId: string): boolean {
    return savedIds.has(connectionId);
  },

  /** A lock stopped a change of passphrase before its swap, since the last unlock (AC-101.10). */
  changeWasInterrupted(): boolean {
    return changeInterrupted;
  },

  onLock(listener: () => void): () => void {
    lockListeners.add(listener);
    return () => lockListeners.delete(listener);
  },

  onUnlock(listener: () => void): () => void {
    unlockListeners.add(listener);
    return () => unlockListeners.delete(listener);
  },

  /** A private copy of a connection's keys for one running transfer. Throws LockedError while locked. */
  lease(connectionId: string): Lease {
    return makeLease(connectionId);
  },

  /** Like `lease`, but while locked it waits for the unlock (queued transfers). Rejects with AbortError when stopped. */
  leaseWhenUnlocked(connectionId: string, signal?: AbortSignal): Promise<Lease> {
    if (secrets.has(connectionId)) return Promise.resolve(makeLease(connectionId));
    return new Promise<Lease>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      const waiter: Waiter = {
        connectionId,
        resolve,
        reject,
        signal,
        onAbort: () => {
          waiters.delete(waiter);
          reject(abortError());
        },
      };
      signal?.addEventListener("abort", waiter.onAbort, { once: true });
      waiters.add(waiter);
    });
  },

  /** How many transfers hold a lease right now (the Locked screen's banner). */
  leaseCount(): number {
    return leases.size;
  },

  onLeaseChange(listener: () => void): () => void {
    leaseListeners.add(listener);
    return () => leaseListeners.delete(listener);
  },

  /**
   * Cancel every running transfer: "Stop transfers and lock" (C-38). Transfers still waiting for the unlock stay queued
   * (AC-9.6); Forget passes `includeWaiting` because nothing will be there to start them.
   */
  stopLeases(options: { includeWaiting?: boolean; connectionId?: string } = {}): void {
    const mine = (id: string) => options.connectionId === undefined || id === options.connectionId;
    if (options.includeWaiting === true) {
      for (const waiter of [...waiters]) {
        if (!mine(waiter.connectionId)) continue;
        waiters.delete(waiter);
        waiter.signal?.removeEventListener("abort", waiter.onAbort);
        waiter.reject(abortError());
      }
    }
    for (const { lease, controller } of [...leases]) if (mine(lease.connectionId)) controller.abort();
  },

  /** Resolves when no lease is held (for one connection, when none of its leases is), or after `timeoutMs`: the aborted transfers have then cleaned up at the provider. */
  leasesSettled(timeoutMs: number, connectionId?: string): Promise<void> {
    const held = () => [...leases].some(({ lease }) => connectionId === undefined || lease.connectionId === connectionId);
    if (!held()) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(done, timeoutMs);
      const off = vault.onLeaseChange(() => { if (!held()) done(); });
      function done() {
        clearTimeout(timer);
        off();
        resolve();
      }
    });
  },
};

/** `vault.onLock` as a plain function, for a field that hides what was typed on a lock (AC-9.9). */
export const onLocked = (listener: () => void): (() => void) => vault.onLock(listener);
