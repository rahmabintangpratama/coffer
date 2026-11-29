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

  it("leaves the old passphrase working when sealing fails half way", async () => {
    const before = await records();
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    let calls = 0;
    vi.spyOn(crypto.subtle, "encrypt").mockImplementation((...args) => ((calls += 1) === 2 ? Promise.reject(new Error("injected")) : encrypt(...args)));
    await expect(vault.changePassphrase(OLD, NEW)).rejects.toThrow("injected");
    vi.restoreAllMocks();
    await unchanged(before);
  });

  it("leaves the old passphrase working when the second write of the swap fails", async () => {
    const before = await records();
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called below with the store it was called on
    const put = IDBObjectStore.prototype.put;
    let calls = 0;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      if ((calls += 1) === 2) throw new DOMException("injected", "DataError");
      return put.apply(this, args);
    });
    await expect(vault.changePassphrase(OLD, NEW)).rejects.toThrow();
    vi.restoreAllMocks();
    await unchanged(before);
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

  it("lets a lock that arrives during the change win", async () => {
    const before = await records();
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "encrypt").mockImplementation((...args) => { vault.lock(); return encrypt(...args); });
    await expect(vault.changePassphrase(OLD, NEW)).rejects.toBeInstanceOf(LockedError);
    vi.restoreAllMocks();
    expect(vault.isUnlocked()).toBe(false);
    await unchanged(before);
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
});

describe("AC-101.6 neither passphrase is kept", () => {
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
