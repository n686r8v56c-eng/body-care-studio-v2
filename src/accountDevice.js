import { containsImageId, makeDevice } from './deviceRecords.js';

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
  const includesImage = (result, id, recordType) => {
    for (const [key, record] of result) {
      const [type, recordKey] = JSON.parse(key);
      if (recordType === 'safe-book' ? type !== 'safe-book' : type !== 'preference' || !ownsBook(recordKey)) continue;
      if (containsImageId(record, id, ['imageId', 'instagramCoverId'])) return true;
    }
    return false;
  };
  const device = makeDevice({
    ownsPreference: key => ownsBook(key) || key === 'motion-flow:' + user || key === forceMapKey(user),
    sources: [
      {
        name: 'safe-book', db: 'body-care-safe-books-v1', store: 'entries', schema: { entries: {} },
        owns: ownsSafeBook, accept: ownsSafeBook
      },
      {
        name: 'safe-image', db: 'body-care-safe-books-v1', store: 'entries', schema: { entries: {} },
        owns: (key, value, result) => typeof key === 'string' && key.startsWith('image:') &&
          value instanceof Blob && includesImage(result, key.slice(6), 'safe-book'),
        accept: (key, value) => typeof key === 'string' && key.startsWith('image:') && isImage(key.slice(6)) && value instanceof Blob
      },
      {
        name: 'genre-image', db: 'body-care-v2-book-images', store: 'images', schema: { images: {} },
        owns: (key, value, result) => isImage(key) && value instanceof Blob && includesImage(result, key, 'preference'),
        accept: (key, value) => isImage(key) && value instanceof Blob
      }
    ]
  });
  return {
    ...device,
    async read() {
      claimLegacyForceMap(user);
      return device.read();
    }
  };
}
