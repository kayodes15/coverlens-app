// Device only storage: one IndexedDB database with the state record and document files.
// Replaces Dexie (fewer dependencies; nothing here needs more than get and put).
import { Snapshot, emptySnapshot, type Snapshot as SnapshotT } from "./model";

const DB = "coverlens-public", VERSION = 1, STATE = "state", FILES = "files", KEY = "main";

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error ?? new Error("Storage error")); });
}
function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("Storage transaction failed")); });
}
function open(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("This browser does not offer local storage"));
  const r = indexedDB.open(DB, VERSION);
  r.onupgradeneeded = () => { const db = r.result; if (!db.objectStoreNames.contains(STATE)) db.createObjectStore(STATE); if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES); };
  return request(r);
}

export interface Store {
  load(): Promise<SnapshotT>;
  save(s: SnapshotT): Promise<void>;
  putFile(id: string, blob: Blob, next: SnapshotT): Promise<void>;
  getFile(id: string): Promise<Blob | undefined>;
  deleteFile(id: string, next: SnapshotT): Promise<void>;
  replaceAll(s: SnapshotT, files: ReadonlyMap<string, Blob>): Promise<void>;
  wipe(): Promise<void>;
  readonly persistent: boolean;
}

export class BrowserStore implements Store {
  readonly persistent = true;
  private db = open();
  async load() {
    const db = await this.db;
    const raw = await request(db.transaction(STATE).objectStore(STATE).get(KEY));
    return raw ? Snapshot.parse(raw) : emptySnapshot();
  }
  async save(s: SnapshotT) {
    const db = await this.db, tx = db.transaction(STATE, "readwrite");
    tx.objectStore(STATE).put(Snapshot.parse(s), KEY); await done(tx);
  }
  // Document and the state that lists it are written in one transaction.
  async putFile(id: string, blob: Blob, next: SnapshotT) {
    const db = await this.db, tx = db.transaction([STATE, FILES], "readwrite");
    tx.objectStore(FILES).put(blob, id); tx.objectStore(STATE).put(Snapshot.parse(next), KEY); await done(tx);
  }
  async getFile(id: string) {
    const db = await this.db;
    return (await request(db.transaction(FILES).objectStore(FILES).get(id))) as Blob | undefined;
  }
  async deleteFile(id: string, next: SnapshotT) {
    const db = await this.db, tx = db.transaction([STATE, FILES], "readwrite");
    tx.objectStore(FILES).delete(id); tx.objectStore(STATE).put(Snapshot.parse(next), KEY); await done(tx);
  }
  async replaceAll(s: SnapshotT, files: ReadonlyMap<string, Blob>) {
    const checked = Snapshot.parse(s), db = await this.db, tx = db.transaction([STATE, FILES], "readwrite");
    tx.objectStore(FILES).clear();
    for (const [id, blob] of files) tx.objectStore(FILES).put(blob, id);
    tx.objectStore(STATE).put(checked, KEY); await done(tx);
  }
  async wipe() {
    const db = await this.db, tx = db.transaction([STATE, FILES], "readwrite");
    tx.objectStore(FILES).clear(); tx.objectStore(STATE).clear(); await done(tx);
  }
}

// Used when the browser refuses storage (some private windows): the app still works for
// this visit and says clearly that nothing will be kept.
export class MemoryStore implements Store {
  readonly persistent = false;
  private state = emptySnapshot(); private files = new Map<string, Blob>();
  async load() { return this.state; }
  async save(s: SnapshotT) { this.state = Snapshot.parse(s); }
  async putFile(id: string, blob: Blob, next: SnapshotT) { this.files.set(id, blob); await this.save(next); }
  async getFile(id: string) { return this.files.get(id); }
  async deleteFile(id: string, next: SnapshotT) { this.files.delete(id); await this.save(next); }
  async replaceAll(s: SnapshotT, files: ReadonlyMap<string, Blob>) { this.files = new Map(files); await this.save(s); }
  async wipe() { this.state = emptySnapshot(); this.files.clear(); }
}

export async function openStore(): Promise<Store> {
  try { const s = new BrowserStore(); await s.load(); return s; } catch { return new MemoryStore(); }
}
