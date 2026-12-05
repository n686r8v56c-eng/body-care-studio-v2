import { readAccountRemoval } from './accountSync.js';

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('다른 탭에서 저장소를 사용 중이에요.'));
  });
}

export async function readStore(source) {
  const db = await open(source);
  try {
    const store = db.transaction(source.store).objectStore(source.store);
    const [keys, values] = await Promise.all([requestResult(store.getAllKeys()), requestResult(store.getAll())]);
    return keys.map((key, index) => [key, values[index]]);
  } finally {
    db.close();
  }
}

function open(source) {
  const request = indexedDB.open(source.db, 1);
  request.onupgradeneeded = () => {
    for (const [name, options] of Object.entries(source.schema)) {
      request.result.createObjectStore(name, options);
    }
  };
  return requestResult(request);
}

async function writeStore(source, entries, keepExisting) {
  const db = await open(source);
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(source.store, 'readwrite');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('기기 저장이 취소됐어요.'));
      const store = tx.objectStore(source.store);
      try {
        for (const [key, value] of entries) {
          const existing = store.get(key);
          existing.onsuccess = () => {
            if (existing.result !== undefined && (keepExisting || source.media || !source.owns(key, existing.result))) return;
            if (value === undefined) store.delete(key);
            else if (store.keyPath) store.put(value);
            else store.put(value, key);
          };
        }
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

export function makeDevice({ ownsPreference, sources }) {
  const sourceMap = new Map(sources.map(source => [source.name, source]));
  return {
    async read() {
      const result = new Map();
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (ownsPreference(key)) {
          const raw = localStorage.getItem(key);
          try { result.set(JSON.stringify(['preference', key]), JSON.parse(raw)); }
          catch { result.set(JSON.stringify(['preference', key]), raw); }
        }
      }
      for (const source of sources) {
        for (const [key, value] of await readStore(source)) {
          if (source.owns(key, value, result)) result.set(JSON.stringify([source.name, key]), value);
        }
      }
      return result;
    },
    removal(packedKey) {
      const [name, key] = JSON.parse(packedKey);
      const source = sourceMap.get(name);
      return source && readAccountRemoval(source.db, source.store, key);
    },
    async apply(changes, keepExisting = false, canApply = () => true) {
      const groups = new Map();
      const preferences = [];
      for (const [packedKey, value] of changes) {
        const [name, key] = JSON.parse(packedKey);
        if (name === 'preference' && ownsPreference(key)) preferences.push([key, value]);
        const source = sourceMap.get(name);
        if (source && source.accept(key, value)) {
          if (!groups.has(source)) groups.set(source, []);
          groups.get(source).push([key, value]);
        }
      }
      const ordered = [...groups].sort(([a], [b]) => Number(b.media) - Number(a.media));
      for (const [source, entries] of ordered) {
        if (!canApply()) return;
        await writeStore(source, entries, keepExisting);
      }
      for (const [key, value] of preferences) {
        if (!canApply()) return;
        if (keepExisting && localStorage.getItem(key)!==null) continue;
        if (value === undefined) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(value));
      }
    }
  };
}

export function imageReferences(value, ids = new Set()) {
  if (!value || typeof value !== 'object' || value instanceof Blob) return ids;
  if (typeof value.imageId === 'string') ids.add(value.imageId);
  if (typeof value.instagramCoverId === 'string') ids.add(value.instagramCoverId);
  for (const child of Object.values(value)) imageReferences(child, ids);
  return ids;
}
