const table = 'flow_account_records_v1';
const bucket = 'flow-account-files-v1';
const changeEvent = 'flow-account-record-change';

export function accountRecordChanged() {
  window.dispatchEvent(new Event(changeEvent));
}

export function watchAccountTransaction(transaction) {
  if (transaction.mode === 'readwrite') transaction.addEventListener('complete', accountRecordChanged);
  return transaction;
}

export function storeAccountPreference(key, value) {
  if (localStorage.getItem(key) !== value) {
    localStorage.setItem(key, value);
    accountRecordChanged();
  }
}

const encoder = new TextEncoder();
async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
}
const fingerprint = value => digest(encoder.encode(JSON.stringify(value)));

function checked(result) {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

function files(client, user, namespace) {
  const storage = client.storage.from(bucket);
  const known = new Set();
  function path(hash) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('저장된 파일 주소가 올바르지 않아요.');
    return user + '/' + namespace + '/' + hash;
  }
  return {
    async pack(value, pending) {
      if (value instanceof Blob || (typeof value === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(value))) {
        const dataUrl = typeof value === 'string';
        const blob = dataUrl ? await (await fetch(value)).blob() : value;
        const hash = await digest(await blob.arrayBuffer());
        if (!known.has(hash)) pending.set(hash, blob);
        const encoded = { flowFile: hash, format: dataUrl ? 'data-url' : 'blob', mime: blob.type };
        if (typeof File !== 'undefined' && blob instanceof File) {
          encoded.filename = blob.name;
          encoded.lastModified = blob.lastModified;
        }
        return encoded;
      }
      if (Array.isArray(value)) return Promise.all(value.map(entry => this.pack(entry, pending)));
      if (value && typeof value === 'object') {
        const entries = [];
        for (const key of Object.keys(value).sort()) {
          if (value[key] !== undefined) entries.push([key, await this.pack(value[key], pending)]);
        }
        return Object.fromEntries(entries);
      }
      return value ?? null;
    },
    async upload(pending) {
      for (const [hash, blob] of pending) {
        if (known.has(hash)) continue;
        const { error } = await storage.upload(path(hash), blob, { contentType: blob.type || 'application/octet-stream', upsert: false });
        if (error && !['409', 'Duplicate', 'ResourceAlreadyExists'].includes(String(error.statusCode || error.status || error.error || error.code))) throw error;
        known.add(hash);
      }
    },
    async unpack(value) {
      if (value?.flowFile && ['blob', 'data-url'].includes(value.format)) {
        const downloaded = checked(await storage.download(path(value.flowFile)));
        const blob = downloaded.type === value.mime ? downloaded : new Blob([downloaded], { type: value.mime });
        known.add(value.flowFile);
        if (value.format === 'blob') {
          return typeof File !== 'undefined' && typeof value.filename === 'string'
            ? new File([blob], value.filename, { type: value.mime, lastModified: value.lastModified })
            : blob;
        }
        return new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
      }
      if (Array.isArray(value)) return Promise.all(value.map(entry => this.unpack(entry)));
      if (value && typeof value === 'object') {
        const entries = [];
        for (const [key, child] of Object.entries(value)) entries.push([key, await this.unpack(child)]);
        return Object.fromEntries(entries);
      }
      return value;
    }
  };
}

export function createAccountSync({ client, user, namespace, device, onStatus }) {
  const prefix = namespace + ':';
  const markersKey = 'flow-account-baseline:' + prefix + user;
  const media = files(client, user, namespace);
  let stopped = false, timer, tail = Promise.resolve();
  let needsRetry = false;
  let lastStatus = 'loading';
  const halfSecond = 550;

  function show(kind) {
    if (!stopped) {
      lastStatus = kind;
      onStatus(kind);
    }
    return kind;
  }

  function markers() {
    try { return new Map(Object.entries(JSON.parse(localStorage.getItem(markersKey) || '{}'))); }
    catch { return new Map(); }
  }

  async function remoteRows() {
    const rows = [];
    for (let offset = 0; ; offset += 200) {
      const page = checked(await client.from(table).select('record_key,payload,revision')
        .eq('user_id', user).like('record_key', prefix + '%')
        .order('record_key').range(offset, offset + 199));
      rows.push(...page);
      if (page.length < 200) return rows;
    }
  }

  async function sync(pull) {
    if (stopped) return lastStatus;
    if (navigator.onLine === false) { needsRetry = true; return show('pending'); }
    const local = await device.read();
    if (stopped) return lastStatus;
    const baseline = markers();
    const rows = await remoteRows();
    if (stopped) return lastStatus;

    const remote = new Map(rows.map(row => [row.payload.key, row]));
    const keys = new Set([...local.keys(), ...remote.keys(), ...baseline.keys()]);
    const changes = [];
    let conflict = false, refresh = false;

    for (const key of keys) {
      if (stopped) return lastStatus;
      const recordKey = prefix + await fingerprint(key);
      const current = remote.get(key);
      if (current && current.record_key !== recordKey) throw new Error('계정 기록 주소가 일치하지 않아요.');
      const previous = baseline.get(key);
      const pending = new Map();
      const value = local.has(key) ? await media.pack(local.get(key), pending) : null;
      const missing = !local.has(key);
      const localMark = missing ? null : await fingerprint(value);
      const serverMark = current?.payload?.deleted ? null : current?.payload?.hash ?? null;

      if (localMark === serverMark) {
        if (localMark === null) baseline.delete(key);
        else baseline.set(key, localMark);
      } else if ((missing && previous === undefined) || localMark === previous) {
        if (!pull) { refresh = true; continue; }
        const restored = serverMark === null ? undefined : await media.unpack(current.payload.value);
        changes.push([key, restored]);
        if (serverMark === null) baseline.delete(key);
        else baseline.set(key, serverMark);
      } else if (!current || serverMark === previous) {
        await media.upload(pending);
        if (stopped) return lastStatus;
        const payload = { key, hash: localMark, deleted: missing, value };
        if (current) {
          const updated = checked(await client.from(table).update({ payload })
            .eq('user_id', user).eq('record_key', recordKey).eq('revision', current.revision)
            .select('revision').maybeSingle());
          if (!updated) { conflict = true; continue; }
        } else {
          const result = await client.from(table).insert({ user_id: user, record_key: recordKey, payload });
          if (result.error?.code === '23505') { conflict = true; continue; }
          checked(result);
        }
        if (missing) baseline.delete(key);
        else baseline.set(key, localMark);
      } else {
        conflict = true;
      }
    }

    if (stopped) return lastStatus;
    if (changes.length) await device.apply(changes);
    localStorage.setItem(markersKey, JSON.stringify(Object.fromEntries(baseline)));
    needsRetry = false;
    return show(conflict ? 'conflict' : refresh ? 'refresh' : 'saved');
  }

  function run(pull) {
    const next = tail.then(() => sync(pull)).catch(error => {
      console.warn('Account sync:', error.message);
      needsRetry = true;
      return show('pending');
    });
    tail = next;
    return next;
  }

  function schedule() {
    clearTimeout(timer);
    if (stopped) return;
    show('saving');
    timer = setTimeout(() => run(false), halfSecond);
  }
  function onOnline() { if (needsRetry) schedule(); }
  function onVisible() {
    if (document.visibilityState === 'visible') {
      if (needsRetry) schedule();
      else run(false);
    }
  }
  window.addEventListener(changeEvent, schedule);
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisible);

  return {
    start: () => run(true),
    save: () => run(false),
    stop() {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener(changeEvent, schedule);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    }
  };
}

export const accountSyncLabel = {
  loading: '계정 기록 확인 중…',
  saving: '계정에 저장 중…',
  saved: '계정 저장 완료',
  pending: '계정 연결 실패 · 기기에 보관됨',
  conflict: '다른 기기 변경과 충돌 · 이 기기 기록 보존',
  refresh: '다른 기기 변경 있음 · 다시 열면 적용'
};
