/**
 * IndexedDB-backed TTL local store with safe in-memory fallback for Node tests.
 * Stores non-secret plugin caches, TTL timestamps, preferences, and probes.
 * (Secret chat keys ALWAYS remain in CipherGap's vault / Android Keystore.)
 */

const DB_NAME = "eitaa_shell_store_v1";
const STORE_NAME = "kv";
const DB_VERSION = 1;

function hasIndexedDB() {
  return typeof globalThis.indexedDB !== "undefined" && globalThis.indexedDB !== null;
}

export class LocalStore {
  /**
   * @param {{ dbName?: string, now?: () => number, forceMemory?: boolean }} [options]
   */
  constructor(options = {}) {
    this.dbName = options.dbName ?? DB_NAME;
    this.now = options.now ?? (() => Date.now());
    this.useMemory = Boolean(options.forceMemory) || !hasIndexedDB();
    this._memory = new Map();
    this._dbPromise = null;
  }

  _open() {
    if (this.useMemory) return Promise.resolve(null);
    if (this._dbPromise) return this._dbPromise;
    this._dbPromise = new Promise((resolve, reject) => {
      const req = globalThis.indexedDB.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed."));
    });
    return this._dbPromise;
  }

  async _getRaw(key) {
    const k = String(key);
    if (this.useMemory) return this._memory.get(k) ?? null;
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(k);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB read failed."));
    });
  }

  async _putRaw(record) {
    if (this.useMemory) {
      this._memory.set(record.key, record);
      return;
    }
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB write failed."));
    });
  }

  async _deleteRaw(key) {
    const k = String(key);
    if (this.useMemory) {
      this._memory.delete(k);
      return;
    }
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(k);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB delete failed."));
    });
  }

  /**
   * Store a value with optional TTL in milliseconds (0 or null = persistent).
   */
  async set(key, value, ttlMs = null) {
    const cachedAt = this.now();
    const expiresAt = Number.isFinite(ttlMs) && ttlMs > 0 ? cachedAt + ttlMs : null;
    await this._putRaw({ key: String(key), value, cachedAt, expiresAt });
  }

  /**
   * Return full cache entry metadata, including whether it is expired.
   */
  async getEntry(key) {
    const record = await this._getRaw(key);
    if (!record) return null;
    const expired = record.expiresAt !== null && this.now() >= record.expiresAt;
    return {
      key: record.key,
      value: record.value,
      cachedAt: record.cachedAt,
      expiresAt: record.expiresAt,
      expired,
    };
  }

  /**
   * Return cached value if fresh; returns `defaultValue` if absent or expired.
   */
  async get(key, defaultValue = undefined) {
    const entry = await this.getEntry(key);
    if (!entry || entry.expired) return defaultValue;
    return entry.value;
  }

  async delete(key) {
    await this._deleteRaw(key);
  }

  async keys(prefix = "") {
    const p = String(prefix);
    if (this.useMemory) {
      return [...this._memory.keys()].filter((k) => k.startsWith(p));
    }
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAllKeys();
      req.onsuccess = () => resolve((req.result ?? []).map(String).filter((k) => k.startsWith(p)));
      req.onerror = () => reject(req.error ?? new Error("IndexedDB keys failed."));
    });
  }

  async clearExpired() {
    const now = this.now();
    let removed = 0;
    for (const key of await this.keys("")) {
      const rec = await this._getRaw(key);
      if (rec && rec.expiresAt !== null && now >= rec.expiresAt) {
        await this._deleteRaw(key);
        removed += 1;
      }
    }
    return removed;
  }
}
