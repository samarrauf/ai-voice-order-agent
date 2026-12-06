// P10: the browser's IndexedDB for the offline POS. Browser-only (call from client code).
// Database "pos-offline":
//   - "queue": offline orders and payments waiting for the server (lib/offline-queue.ts entries)
//   - "kv":    the menu snapshot per restaurant ("snapshot:<id>") and the OFF-#### counter
// Survives reloads, logout and an expired login, so nothing taken offline is lost.
// Holds only what staff already see on the POS: never cost or profit.

import type { QueueEntry, QueueStore } from "@/lib/offline-queue";
import type { ReadStore } from "@/lib/offline-read-cache";
import { SNAPSHOT_VERSION, type OfflineSnapshot } from "@/lib/offline-pricing";

const DB_NAME = "pos-offline";
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

export const idbAvailable = () => typeof indexedDB !== "undefined";

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", { keyPath: "key" });
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
  }
  return dbPromise;
}

function run<T>(store: "queue" | "kv", mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error ?? req.error);
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      }),
  );
}

export const idbQueue: QueueStore = {
  list: () => run<QueueEntry[]>("queue", "readonly", (s) => s.getAll() as IDBRequest<QueueEntry[]>),
  get: (key) => run<QueueEntry | undefined>("queue", "readonly", (s) => s.get(key) as IDBRequest<QueueEntry | undefined>),
  put: (entry) => run("queue", "readwrite", (s) => s.put(entry)).then(() => undefined),
  remove: (key) => run("queue", "readwrite", (s) => s.delete(key)).then(() => undefined),
};

export async function loadSnapshot(restaurantId: string): Promise<OfflineSnapshot | null> {
  const s = await run<OfflineSnapshot | undefined>("kv", "readonly", (st) => st.get(`snapshot:${restaurantId}`) as IDBRequest<OfflineSnapshot | undefined>);
  return s && s.version === SNAPSHOT_VERSION && s.restaurantId === restaurantId ? s : null;
}

export async function saveSnapshot(snapshot: OfflineSnapshot): Promise<void> {
  await run("kv", "readwrite", (s) => s.put(snapshot, `snapshot:${snapshot.restaurantId}`));
}

/**
 * P10c: the "kv" store as a ReadStore: the saved Reports / Bookings copies (keys "readcache:...").
 * Never holds cost or profit (lib/offline-read-cache.ts strips them before saving).
 */
export const idbReadStore: ReadStore = {
  get: (key) => run<unknown>("kv", "readonly", (s) => s.get(key)),
  put: (key, value) => run("kv", "readwrite", (s) => s.put(value, key)).then(() => undefined),
  keys: () => run<IDBValidKey[]>("kv", "readonly", (s) => s.getAllKeys()).then((ks) => ks.filter((k): k is string => typeof k === "string")),
  remove: (key) => run("kv", "readwrite", (s) => s.delete(key)).then(() => undefined),
};

/** The next OFF-#### number on this device. One readwrite transaction, so two taps never share a number. */
export async function nextLocalCounter(): Promise<number> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    const store = tx.objectStore("kv");
    let next = 1;
    const get = store.get("counter");
    get.onsuccess = () => {
      next = (typeof get.result === "number" ? get.result : 0) + 1;
      store.put(next, "counter");
    };
    tx.oncomplete = () => resolve(next);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * P10b: this device's random id (made once, kept in IndexedDB). Every queued item carries it, so
 * the server can write "offline, device ..." in its audit. Not a secret and not tied to a person.
 */
export async function deviceId(): Promise<string> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    const store = tx.objectStore("kv");
    let id = "";
    const get = store.get("device_id");
    get.onsuccess = () => {
      if (typeof get.result === "string" && /^[A-Za-z0-9-]{8,64}$/.test(get.result)) id = get.result;
      else {
        id = crypto.randomUUID();
        store.put(id, "device_id");
      }
    };
    tx.oncomplete = () => resolve(id);
    tx.onerror = () => reject(tx.error);
  });
}
