export interface CacheEntry {
  text: string;
  ts: number;
}

const DB_NAME = 'butea-sub-db';
const STORE_NAME = 'cache';
const CACHE_MAX = 12_000;
const CACHE_TTL_MS = 90 * 24 * 3600 * 1000;
const CACHE_SWEEP_GAP = 6 * 3600 * 1000;

let dbPromise: Promise<IDBDatabase> | null = null;
let lastSweepAt = 0;
let sweepRunning: Promise<{ total: number; expired: number; overflow: number; skipped?: boolean }> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

export function hashString(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

export function makeCacheKey(text: string, target: string, model: string, provider: string): string {
  return `${hashString(`${text}|${target}|${model}|${provider}`)}:${text.length}`;
}

export async function cacheGetMany(keys: string[]): Promise<Array<CacheEntry | null>> {
  if (!keys.length) return [];
  try {
    const db = await openDB();
    return await new Promise((resolve) => {
      const out: Array<CacheEntry | null> = new Array(keys.length).fill(null);
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      keys.forEach((k, i) => {
        const req = store.get(k);
        req.onsuccess = () => {
          out[i] = (req.result as CacheEntry) || null;
        };
      });
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => resolve(out);
      tx.onabort = () => resolve(out);
    });
  } catch {
    return keys.map(() => null);
  }
}

export async function cacheSet(key: string, text: string): Promise<void> {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({ text, ts: Date.now() } satisfies CacheEntry, key);
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
    if (Date.now() - lastSweepAt > CACHE_SWEEP_GAP) {
      void sweepCache(false);
    }
  } catch {
    /* ignore storage errors */
  }
}

export async function clearCache(): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    /* ignore */
  }
}

export async function sweepCache(
  force = false,
): Promise<{ total: number; expired: number; overflow: number; skipped?: boolean }> {
  const now = Date.now();
  if (!force && now - lastSweepAt < CACHE_SWEEP_GAP) {
    return { total: 0, expired: 0, overflow: 0, skipped: true };
  }
  if (sweepRunning) return sweepRunning;

  sweepRunning = (async () => {
    lastSweepAt = now;
    const stats = { total: 0, expired: 0, overflow: 0 };
    try {
      const db = await openDB();
      const entries = await new Promise<Array<{ key: IDBValidKey; ts: number }>>((resolve) => {
        const out: Array<{ key: IDBValidKey; ts: number }> = [];
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur) return resolve(out);
          const val = cur.value as CacheEntry | undefined;
          out.push({ key: cur.key, ts: val?.ts || 0 });
          cur.continue();
        };
        req.onerror = () => resolve(out);
        tx.onabort = () => resolve(out);
      });

      stats.total = entries.length;
      const drop = new Set<IDBValidKey>();
      const alive: Array<{ key: IDBValidKey; ts: number }> = [];
      for (const e of entries) {
        if (!e.ts || now - e.ts > CACHE_TTL_MS) drop.add(e.key);
        else alive.push(e);
      }
      if (alive.length > CACHE_MAX) {
        alive.sort((a, b) => b.ts - a.ts);
        const keep = Math.floor(CACHE_MAX * 0.8);
        for (const e of alive.slice(keep)) drop.add(e.key);
      }
      stats.expired = entries.length - alive.length;
      stats.overflow = drop.size - stats.expired;
      if (!drop.size) return stats;

      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        drop.forEach((k) => store.delete(k));
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      });
      return stats;
    } catch {
      return stats;
    } finally {
      sweepRunning = null;
    }
  })();

  return sweepRunning;
}
