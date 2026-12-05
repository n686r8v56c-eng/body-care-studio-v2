import { imageReferences, makeDevice } from './deviceRecords.js';

const forceMap = 'body-care-force-map-v1';
export function forceMapKey(user) {
  return forceMap + ':' + (user || 'guest');
}

function claimLegacyForceMap(user) {
  const legacy = localStorage.getItem(forceMap);
  if (!legacy || localStorage.getItem(forceMapKey(user)) || localStorage.getItem(forceMap + ':owner')) return;
  const existingAccounts = Object.keys(localStorage).filter(key => /^body-care-studio-v1-[a-f0-9-]{36}$/i.test(key));
  if (existingAccounts.length === 1 && existingAccounts[0] === 'body-care-studio-v1-' + user) {
    localStorage.setItem(forceMapKey(user), legacy);
    localStorage.setItem(forceMap + ':owner', user);
  }
}

export function bodyAccountDevice(user) {
  const ownsBook = key => String(key).startsWith('body-care-v2-book:' + user + ':');
  const ownsSafeBook = key => String(key).startsWith('book:' + user + ':') && !String(key).includes(':history:');
  const isImage = key => typeof key === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(key);
  const ownHistory = key => String(key).startsWith('book:' + user + ':') && String(key).includes(':history:');
  function imageKey(record, id) {
    return record === 'preference' ? JSON.stringify(['genre-image',id])
      : JSON.stringify(['safe-image','image:' + id]);
  }
  const references = new WeakMap();
  function required(records) {
    if (!references.has(records)) {
      const map = new Map();
      for (const [packed, value] of records) {
        const [kind, key] = JSON.parse(packed);
        if (kind === 'safe-book' || kind === 'safe-history' || (kind === 'preference' && ownsBook(key))) {
          map.set(packed, [...imageReferences(value)].map(id => imageKey(kind,id)));
        }
      }
      references.set(records,map);
    }
    return references.get(records);
  }
  const contains = (records, key) => [...required(records).values()].some(ids => ids.includes(key));
  const device = makeDevice({
    ownsPreference: key => ownsBook(key) || key === 'motion-flow:' + user || key === forceMapKey(user) || String(key).startsWith('body-care-last-timer-kind:' + user + ':'),
    sources: [
      {
        name: 'safe-book', db: 'body-care-safe-books-v1', store: 'entries', schema: { entries: {} },
        owns: (key,value) => ownsSafeBook(key) && Array.isArray(value?.folders),
        accept: (key,value) => ownsSafeBook(key) && Array.isArray(value?.folders)
      },
      {
        name: 'safe-history', db: 'body-care-safe-books-v1', store: 'entries', schema: { entries: {} },
        owns: (key,value) => ownHistory(key) && Array.isArray(value?.data?.folders),
        accept: (key,value) => ownHistory(key) && Array.isArray(value?.data?.folders)
      },
      {
        media: true, name: 'safe-image', db: 'body-care-safe-books-v1', store: 'entries', schema: { entries: {} },
        owns: (key, value, result) => typeof key === 'string' && key.startsWith('image:') &&
          value instanceof Blob && contains(result, JSON.stringify(['safe-image',key])),
        accept: (key, value) => typeof key === 'string' && key.startsWith('image:') && isImage(key.slice(6)) && value instanceof Blob
      },
      {
        media: true, name: 'genre-image', db: 'body-care-v2-book-images', store: 'images', schema: { images: {} },
        owns: (key, value, result) => isImage(key) && value instanceof Blob && contains(result, JSON.stringify(['genre-image',key])),
        accept: (key, value) => isImage(key) && value instanceof Blob
      }
    ]
  });
  return {
    ...device,
    incomplete(records) {
      return new Set([...required(records)].filter(([, ids]) => ids.some(id => !(records.get(id) instanceof Blob))).map(([key]) => key));
    },
    async read() {
      claimLegacyForceMap(user);
      return device.read();
    }
  };
}
