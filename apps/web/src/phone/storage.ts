import { parsePairing, randomId, validId, type Pairing } from "../../../../packages/core/src/phone/protocol.ts";
import type { Cursors } from "../../../../packages/core/src/phone/mailbox.ts";

export interface SavedPair extends Pairing { cursors: Cursors; writes: number[]; collected?: number; directFailures?: Record<string, number> }

export function browserInstallId() {
  const key = "youhaness.phone.install";
  const saved = localStorage.getItem(key);
  if (validId(saved)) return saved;
  const id = randomId();
  localStorage.setItem(key, id);
  return id;
}

let database: Promise<IDBDatabase> | undefined;
function db() {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("youhaness-phone-v1", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("pcs", { keyPath: "pcId" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { database = undefined; reject(request.error); };
  });
}

async function transact<T>(mode: IDBTransactionMode, perform: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const open = await db();
  return new Promise((resolve, reject) => {
    const tx = open.transaction("pcs", mode);
    const request = perform(tx.objectStore("pcs"));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

export const phones = () => transact<SavedPair[]>("readonly", (store) => store.getAll());
export const savePhone = (pair: SavedPair) => transact("readwrite", (store) => store.put(pair));
export const removePhone = (id: string) => transact("readwrite", (store) => store.delete(id));

export async function importPair(value: string): Promise<SavedPair> {
  const pair = { ...parsePairing(value), cursors: {}, writes: [] };
  const former = (await phones()).find((p) => p.pcId === pair.pcId && p.deviceId === pair.deviceId);
  if (former) return former;
  await savePhone(pair);
  return pair;
}

export function takePairFragment() {
  if (!location.hash.startsWith("#pair=")) return;
  const raw = location.hash.slice(6);
  history.replaceState(history.state, "", location.pathname + location.search);
  return raw;
}
