// @vitest-environment node
import "fake-indexeddb/auto";
import { deleteDB } from "idb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectionStore } from "./connection-store";
import { bindingOf, deriveKey, KDF_ITERATIONS, newKdfParams, seal, WrongPassphraseError } from "./crypto";
import { closeSharedDb, DB_NAME } from "./db";
import { LocksUnavailableError, LockedError, UnreadableRecordError, vault, WeakPassphraseError } from "./vault";

// FR-101, AC-101.3 to AC-101.6, C-73: changing the passphrase, against fake IndexedDB and real Web Crypto.
const OLD = "correct horse battery staple";
const NEW = "a different, longer passphrase";
const keysOf = (id: string) => ({ accessKeyId: `AKFAKE-${id}`, secretAccessKey: `fake-secret-${id}-not-real` });
const summary = (id: string) => ({
  id, name: `Test · ${id}`, providerId: "custom", fields: {}, endpoint: "http://127.0.0.1:9000", region: "us-east-1",
  addressingStyle: "path" as const, bucket: id, access: "readWrite" as const, createdAt: "2026-11-22T00:00:00.000Z",
});

const store = new Map<string, string>();
const fakeStorage: Storage = {
  get length() { return store.size; },
  clear: () => { store.clear(); },
  getItem: (key) => store.get(key) ?? null,
  key: (index) => [...store.keys()][index] ?? null,
  removeItem: (key) => { store.delete(key); },
  setItem: (key, value) => { store.set(key, value); },
};

/** Web Locks as far as the vault uses them: one holder per name, the others wait their turn. */
function fakeLocks() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request<T>(name: string, task: () => Promise<T>): Promise<T> {
      const run = (tails.get(name) ?? Promise.resolve()).then(() => task());
      tails.set(name, run.catch(() => undefined));
      return run;
    },
    query: () => Promise.resolve({ held: [], pending: [] }),
  };
}

beforeEach(async () => {
  store.clear();
  (globalThis as { window?: unknown }).window = { localStorage: fakeStorage };
  vi.stubGlobal("navigator", { locks: fakeLocks() });
  await closeSharedDb();
  await deleteDB(DB_NAME);
  for (const id of ["c1", "c2", "c3"]) {
    vault.put(id, keysOf(id));
    await vault.save(summary(id), OLD);
  }
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vault.lock();
  await closeSharedDb();
  delete (globalThis as { window?: unknown }).window;
});

const records = async () => JSON.stringify(await connectionStore.list());
/** What a fresh session gets with a passphrase. */
async function opens(passphrase: string) {
  vault.lock();
  const opened = await vault.unlock(passphrase);
  return Promise.all(opened.map(async (connection) => [connection.id, (await vault.credentialsFor(connection.id)).secretAccessKey]));
}
const everyKey = ["c1", "c2", "c3"].map((id) => [id, keysOf(id).secretAccessKey]);
async function unchanged(before: string) {
  expect(await records()).toBe(before);
  await expect(opens(OLD)).resolves.toEqual(everyKey);
}

describe("AC-101.3 what is asked for", () => {
  it("changes nothing for a wrong current passphrase", async () => {
    const before = await records();
    await expect(vault.changePassphrase("not the passphrase at all", NEW)).rejects.toBeInstanceOf(WrongPassphraseError);
    await unchanged(before);
  });

  it("changes nothing for a new passphrase under 12 characters", async () => {
    const before = await records();
    await expect(vault.changePassphrase(OLD, "elevenchars")).rejects.toBeInstanceOf(WeakPassphraseError);
    await unchanged(before);
  });
});

describe("AC-101.4 every record, or none", () => {
  it("seals every connection again under one new salt; only the new passphrase opens them", async () => {
    const before = await connectionStore.list();
    await vault.changePassphrase(OLD, NEW);
    const after = await connectionStore.list();
    const sealed = after.map((profile) => profile.credentials as { salt: string; iv: string; data: string; iterations: number });
    expect(new Set(sealed.map((item) => item.salt)).size).toBe(1);
    expect(sealed[0]?.salt).not.toBe((before[0]?.credentials as { salt: string }).salt);
    expect(new Set(sealed.map((item) => item.iv)).size).toBe(3);
    expect(sealed.every((item) => item.iterations === KDF_ITERATIONS)).toBe(true);
    // Nothing else of a profile changes.
    const bare = (profiles: typeof before) => profiles.map((profile) => ({ ...profile, credentials: undefined }));
    expect(bare(after)).toEqual(bare(before));
    await expect(opens(NEW)).resolves.toEqual(everyKey);
    vault.lock();
    await expect(vault.unlock(OLD)).rejects.toBeInstanceOf(WrongPassphraseError);
  });

  it("keeps the open tab working: a later save is made under the new key", async () => {
    await vault.changePassphrase(OLD, NEW);
    vault.put("c4", keysOf("c4"));
    await vault.save(summary("c4"));
    await expect(opens(NEW)).resolves.toHaveLength(4);
  });

  it("refuses to swap when the stored records changed meanwhile", async () => {
    const list = connectionStore.list.bind(connectionStore);
    vi.spyOn(connectionStore, "list").mockImplementationOnce(async () => {
      const seen = await list();
      // Another writer that holds no lock removes one after it was read.
      await connectionStore.delete("c3");
      return seen;
    });
    await expect(vault.changePassphrase(OLD, NEW)).rejects.toThrow();
    expect((await connectionStore.list()).map((profile) => profile.id)).toEqual(["c1", "c2"]);
    await expect(opens(OLD)).resolves.toHaveLength(2);
  });

  it("changes nothing while one saved record cannot be opened with the current passphrase", async () => {
    const params = newKdfParams();
    const other = await deriveKey("somebody else's passphrase", params);
    await connectionStore.put({ ...summary("odd"), credentials: { storage: "encrypted", ...(await seal(other, bindingOf(summary("odd")), keysOf("odd"), params)) } });
    const before = await records();
    const error = await vault.changePassphrase(OLD, NEW).then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(UnreadableRecordError);
    // It says which, without anything sealed.
    expect((error as UnreadableRecordError).connections).toEqual([summary("odd")]);
    expect(await records()).toBe(before);
    // Without it the change goes through.
    await vault.remove("odd");
    await expect(vault.changePassphrase(OLD, NEW)).resolves.toBeUndefined();
  });

  it("does not open a locked vault", async () => {
    vault.lock();
    await vault.changePassphrase(OLD, NEW);
    expect(vault.isUnlocked()).toBe(false);
    await expect(opens(NEW)).resolves.toEqual(everyKey);
  });

  it("never lowers the work factor of the records it replaces (ADR-005)", async () => {
    const higher = KDF_ITERATIONS + 100_000;
    const params = newKdfParams(higher);
    const key = await deriveKey(OLD, params);
    for (const id of ["c1", "c2", "c3"]) await connectionStore.put({ ...summary(id), credentials: { storage: "encrypted", ...(await seal(key, bindingOf(summary(id)), keysOf(id), params)) } });
    await vault.changePassphrase(OLD, NEW);
    const after = await connectionStore.list();
    expect(after.map((profile) => (profile.credentials as { iterations: number }).iterations)).toEqual([higher, higher, higher]);
    await expect(opens(NEW)).resolves.toEqual(everyKey);
  });
});

/** Fail the `nth` call of a Web Crypto method with `error`; the others run. */
function failCall(method: "deriveKey" | "encrypt" | "decrypt", nth: number, error: Error = new Error("injected")) {
  const real = (crypto.subtle[method] as (...args: unknown[]) => Promise<unknown>).bind(crypto.subtle);
  let calls = 0;
  vi.spyOn(crypto.subtle, method).mockImplementation(((...args: unknown[]) => ((calls += 1) === nth ? Promise.reject(error) : real(...args))) as never);
}

/** Run `hook` with the request of the `nth` put into IndexedDB. */
function onPut(nth: number, hook: (store: IDBObjectStore, request: IDBRequest) => void) {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called below with the store it was called on
  const put = IDBObjectStore.prototype.put;
  let calls = 0;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
    const request = put.apply(this, args);
    if ((calls += 1) === nth) hook(this, request);
    return request;
  });
}

// With three records under one salt: one old key and one new key are derived, and records are decrypted three times to
// open them and three times to read the new ones back.
const BEFORE_THE_COMMIT: readonly (readonly [string, () => void])[] = [
  ["reading the saved records", () => { vi.spyOn(connectionStore, "list").mockRejectedValueOnce(new Error("injected")); }],
  ["deriving the old key", () => { failCall("deriveKey", 1); }],
  ["opening a record, for a reason that is not the passphrase", () => { failCall("decrypt", 2); }],
  ["deriving the new key", () => { failCall("deriveKey", 2); }],
  ["sealing the second record", () => { failCall("encrypt", 2); }],
  ["reading a new record back", () => { failCall("decrypt", 4, new DOMException("injected", "OperationError")); }],
  ["reading the records again inside the swap", () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called below with the store it was called on
    const getAll = IDBObjectStore.prototype.getAll;
    let calls = 0;
    vi.spyOn(IDBObjectStore.prototype, "getAll").mockImplementation(function (this: IDBObjectStore, ...args) {
      if ((calls += 1) === 2) throw new DOMException("injected", "UnknownError");
      return getAll.apply(this, args);
    });
  }],
  ["the second write of the swap", () => { onPut(2, () => { throw new DOMException("injected", "DataError"); }); }],
  ["the commit, after every write was accepted", () => { onPut(3, (store, request) => { request.addEventListener("success", () => { store.transaction.abort(); }); }); }],
];

describe("AC-101.4 a failure before the commit changes nothing and the old passphrase works", () => {
  it.each(BEFORE_THE_COMMIT)("%s", async (_point, inject) => {
    const before = await records();
    inject();
    const error = await vault.changePassphrase(OLD, NEW).then(() => null, (thrown: unknown) => thrown);
    expect(error).not.toBeNull();
    // Not reported as a wrong passphrase, and no connection is offered for removal.
    expect(error).not.toBeInstanceOf(WrongPassphraseError);
    expect(error).not.toBeInstanceOf(UnreadableRecordError);
    for (const passphrase of [OLD, NEW]) expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain(passphrase);
    vi.restoreAllMocks();
    await unchanged(before);
  });
});

describe("AC-101.4 once the swap is committed", () => {
  it("a failure right after it leaves the new passphrase working, and the old key cannot write", async () => {
    const swap = connectionStore.swap.bind(connectionStore);
    vi.spyOn(connectionStore, "swap").mockImplementationOnce(async (expected, next) => {
      await swap(expected, next);
      throw new Error("injected");
    });
    await expect(vault.changePassphrase(OLD, NEW)).rejects.toThrow("injected");
    vi.restoreAllMocks();
    const after = await records();
    vault.put("c4", keysOf("c4"));
    await expect(vault.save(summary("c4"))).rejects.toBeInstanceOf(LockedError);
    expect(await records()).toBe(after);
    await expect(opens(NEW)).resolves.toEqual(everyKey);
    vault.lock();
    await expect(vault.unlock(OLD)).rejects.toBeInstanceOf(WrongPassphraseError);
  });
});

describe("AC-101.9 a lock during the change", () => {
  it.each([
    ["while the old key is derived", "deriveKey"],
    ["while the records are sealed", "encrypt"],
    ["while the new records are read back", "decrypt"],
  ] as const)("%s: nothing changes and the vault stays locked", async (_when, method) => {
    const before = await records();
    const real = (crypto.subtle[method] as (...args: unknown[]) => Promise<unknown>).bind(crypto.subtle);
    let calls = 0;
    // The last of the three read-backs is the sixth decryption.
    const at = method === "decrypt" ? 6 : 1;
    vi.spyOn(crypto.subtle, method).mockImplementation(((...args: unknown[]) => { if ((calls += 1) === at) vault.lock(); return real(...args); }) as never);
    await expect(vault.changePassphrase(OLD, NEW)).rejects.toBeInstanceOf(LockedError);
    vi.restoreAllMocks();
    expect(vault.isUnlocked()).toBe(false);
    await unchanged(before);
  });

  it("once the swap has started: the change completes and the vault stays locked", async () => {
    const swap = connectionStore.swap.bind(connectionStore);
    vi.spyOn(connectionStore, "swap").mockImplementationOnce((expected, next) => {
      const run = swap(expected, next);
      vault.lock();
      return run;
    });
    await expect(vault.changePassphrase(OLD, NEW)).resolves.toBeUndefined();
    expect(vault.isUnlocked()).toBe(false);
    expect(vault.has("c1")).toBe(false);
    await expect(opens(NEW)).resolves.toEqual(everyKey);
  });
});

describe("AC-101.6 neither passphrase is kept", () => {
  it("writes neither to the console, whether the change works or not", async () => {
    const console_ = (["log", "info", "warn", "error", "debug", "trace"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
    await expect(vault.changePassphrase("not the passphrase at all", NEW)).rejects.toBeDefined();
    await vault.changePassphrase(OLD, NEW);
    for (const spy of console_) expect(spy).not.toHaveBeenCalled();
  });

  it("stores neither, in IndexedDB or web storage", async () => {
    await vault.changePassphrase(OLD, NEW);
    const dump = (await records()) + JSON.stringify([...store]);
    for (const passphrase of [OLD, NEW]) expect(dump).not.toContain(passphrase);
  });
});

describe("AC-101.5 without Web Locks", () => {
  it("refuses the change and touches nothing: other tabs could not be kept out", async () => {
    const before = await records();
    const derive = vi.spyOn(crypto.subtle, "deriveKey");
    vi.stubGlobal("navigator", {});
    await expect(vault.changePassphrase(OLD, NEW)).rejects.toBeInstanceOf(LocksUnavailableError);
    expect(derive).not.toHaveBeenCalled();
    expect(vault.isUnlocked()).toBe(true);
    await unchanged(before);
  });
});

describe("AC-101.5 other tabs", () => {
  /** A second tab: its own vault in memory, over the same stored records. */
  async function otherTab() {
    vi.resetModules();
    return (await import("./vault")).vault;
  }

  it("cannot unlock until the change is done, and then only with the new passphrase", async () => {
    const tab = await otherTab();
    const order: string[] = [];
    const change = vault.changePassphrase(OLD, NEW).then(() => order.push("changed"));
    const unlock = tab.unlock(OLD).then(() => order.push("unlocked"), () => order.push("refused"));
    await Promise.all([change, unlock]);
    expect(order).toEqual(["changed", "refused"]);
    await expect(tab.unlock(NEW)).resolves.toHaveLength(3);
  });

  it("with the old key still in memory it locks instead of writing", async () => {
    const tab = await otherTab();
    await tab.unlock(OLD);
    await vault.changePassphrase(OLD, NEW);
    const before = await records();
    tab.put("c4", keysOf("c4"));
    // By name: the second tab has its own copy of the error class.
    await expect(tab.save(summary("c4"))).rejects.toMatchObject({ name: "LockedError" });
    expect(tab.isUnlocked()).toBe(false);
    expect(await records()).toBe(before);
  });
});

describe("AC-101.10 a lock that stops a change is noted for the Unlock screen", () => {
  it("before the swap: noted until the next unlock", async () => {
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "encrypt").mockImplementationOnce((...args) => { vault.lock(); return encrypt(...args); });
    expect(vault.changeWasInterrupted()).toBe(false);
    await expect(vault.changePassphrase(OLD, NEW)).rejects.toBeInstanceOf(LockedError);
    vi.restoreAllMocks();
    expect(vault.changeWasInterrupted()).toBe(true);
    await vault.unlock(OLD);
    expect(vault.changeWasInterrupted()).toBe(false);
  });

  it("once the swap has started: not noted, the change went through", async () => {
    const swap = connectionStore.swap.bind(connectionStore);
    vi.spyOn(connectionStore, "swap").mockImplementationOnce((expected, next) => {
      const run = swap(expected, next);
      vault.lock();
      return run;
    });
    await vault.changePassphrase(OLD, NEW);
    expect(vault.changeWasInterrupted()).toBe(false);
  });

  it("a lock with no change running notes nothing, nor does a failed change", async () => {
    vault.lock();
    expect(vault.changeWasInterrupted()).toBe(false);
    await vault.unlock(OLD);
    await expect(vault.changePassphrase("not the passphrase at all", NEW)).rejects.toBeDefined();
    vault.lock();
    expect(vault.changeWasInterrupted()).toBe(false);
  });
});
