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

const removalKey = (db, store, key) => 'beauty-account-removal:' + JSON.stringify([db, store, key]);

export function deleteAccountRecord(store, key) {
  const transaction = store.transaction;
  const marker = removalKey(transaction.db.name, store.name, key);
  transaction.addEventListener('complete', () => {
    try { localStorage.setItem(marker, crypto.randomUUID()); }
    catch (error) { console.warn('Account removal:', error.message); }
    accountRecordChanged();
  }, { once: true });
  return store.delete(key);
}

export function readAccountRemoval(db, store, key) {
  const marker = removalKey(db, store, key);
  const token = localStorage.getItem(marker);
  return token && (() => {
    if (localStorage.getItem(marker) === token) localStorage.removeItem(marker);
  });
}

export function storeAccountPreference(key, value) {
  const prior=localStorage.getItem(key);
  if (prior !== value) {
    let navigationOnly=false;
    if(key.startsWith('body-care-v2-book:')&&prior!==null){try{navigationOnly=JSON.stringify(bookContent(JSON.parse(prior)))===JSON.stringify(bookContent(JSON.parse(value)))}catch{}}
    localStorage.setItem(key, value);
    if(!navigationOnly)accountRecordChanged();
  }
}

const encoder = new TextEncoder();
async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
}
const fingerprint = value => digest(encoder.encode(JSON.stringify(value)));
// JSONB does not preserve object key ordering. Keep existing wire hashes and
// reconstruct the original pack() ordering when checking plain genre books.
function sortedJson(value){
 if(Array.isArray(value))return value.map(sortedJson);
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,sortedJson(value[key])]));
 return value;
}
const bookNav=['folder','selectedSubfolders','selectedMiddleFolders'];
function bookContent(value){
 if(!value||typeof value!=='object'||Array.isArray(value))return value;
 return sortedJson(Object.fromEntries(Object.entries(value).filter(([key])=>!bookNav.includes(key))));
}
const bookHash=value=>fingerprint(bookContent(value));
function keepBookNav(server,local){
 if(!server||typeof server!=='object'||!local||typeof local!=='object')return server;
 const result={...server};for(const key of bookNav)if(Object.prototype.hasOwnProperty.call(local,key))result[key]=local[key];return result;
}
async function verifiedBook(payload){
 return !!payload&&typeof payload.hash==='string'&&await fingerprint(sortedJson(payload.value))===payload.hash;
}

function checked(result) {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

function files(client, user, namespace, stopped) {
  const storage = client.storage.from(bucket);
  const known = new Set();
  const fileMarker = hash => 'flow-account-file:' + user + ':' + namespace + ':' + hash;
  const confirmed = hash => { try { return localStorage.getItem(fileMarker(hash)) === '1'; } catch { return false; } };
  function remember(hash) { known.add(hash); try { localStorage.setItem(fileMarker(hash), '1'); } catch {} }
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
        if (!known.has(hash) && !confirmed(hash)) pending.set(hash, blob);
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
        if (stopped()) throw new Error('백업 중단');
        if (known.has(hash) || confirmed(hash)) continue;
        const { error } = await storage.upload(path(hash), blob, { contentType: blob.type || 'application/octet-stream', upsert: false });
        if (error && !['409', 'Duplicate', 'ResourceAlreadyExists'].includes(String(error.statusCode || error.status || error.error || error.code))) throw error;
        remember(hash);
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

export function createAccountSync({ client, user, namespace, device, onStatus, onRestored }) {
  const prefix = namespace + ':';
  const markersKey = 'flow-account-baseline:' + prefix + user;
  const media = files(client, user, namespace, () => stopped);
  const successKey = 'flow-account-success:' + prefix + user;
  const restoreNeededKey = 'flow-account-restore-needed:' + prefix + user;
  function requireRestore() { try { localStorage.setItem(restoreNeededKey, '1'); } catch {} }
  // A prior backup is not enough if the actual local records or referenced media are missing.
  async function canStartFromDevice() {
    try {
      if (!lastSuccess() || localStorage.getItem(restoreNeededKey)) return false;
      const baseline = markers();
      if (!baseline.size) return false;
      const local = await device.read();
      if (device.incomplete?.(local)?.size) return false;
      return [...baseline.keys()].every(key => local.has(key) || device.removal?.(key));
    } catch { return false; }
  }
  const semanticKey='flow-account-book-content:'+prefix+user;
  function semanticMarkers(){try{return new Map(Object.entries(JSON.parse(localStorage.getItem(semanticKey)||'{}')))}catch{return new Map()}}
  function semanticCheckpoint(map){localStorage.setItem(semanticKey,JSON.stringify(Object.fromEntries(map)))}
  let progress = null;
  function lastSuccess() { try { return localStorage.getItem(successKey); } catch { return null; } }
  function checkpoint(baseline) { localStorage.setItem(markersKey, JSON.stringify(Object.fromEntries(baseline))); }
  let stopped = false, timer, tail = Promise.resolve();
  let retryTimer, activity = 0;
  const conflictPrefix = namespace + '-conflict:';
  let lastStatus = 'loading';
  const halfSecond = 550;

  function show(kind) {
    if (!stopped) {
      lastStatus = kind;
      onStatus(kind, { ...progress, lastSuccess: lastSuccess() });
    }
    return kind;
  }

  function markers() {
    try { return new Map(Object.entries(JSON.parse(localStorage.getItem(markersKey) || '{}'))); }
    catch { return new Map(); }
  }

  async function remoteRows() {
    const rows = [];
    while (true) {
      let query = client.from(table).select('record_key,payload,revision,updated_at')
        .eq('user_id', user).like('record_key', prefix + '%')
        .order('record_key').limit(200);
      if (rows.length) query = query.gt('record_key', rows.at(-1).record_key);
      const page = checked(await query);
      rows.push(...page);
      if (page.length < 200) return rows;
    }
  }

  async function archiveConflict(key, hash, value, pending) {
    await media.upload(pending);
    const recordKey = conflictPrefix + await fingerprint([key, hash]);
    const result = await client.from(table).insert({
      user_id: user, record_key: recordKey, payload: { key, hash, value }
    });
    if (result.error?.code !== '23505') checked(result);
    else { const existing=checked(await client.from(table).select('payload,revision').eq('user_id',user).eq('record_key',recordKey).maybeSingle()); if(existing?.payload?.resolvedAt){const {resolvedAt,selectedHash,...preserved}=existing.payload;checked(await client.from(table).update({payload:preserved}).eq('user_id',user).eq('record_key',recordKey).eq('revision',existing.revision).select('revision').maybeSingle());} }
  }

  async function conflictRows() {
    const rows=[];
    while(true){
      let q=client.from(table).select('record_key,payload,revision,updated_at').eq('user_id',user).like('record_key',conflictPrefix+'%').order('record_key').limit(200);
      if(rows.length)q=q.gt('record_key',rows.at(-1).record_key);
      const page=checked(await q);rows.push(...page);if(page.length<200)return rows;
    }
  }
  const isGenreBook=key=>{try{const [kind,id]=JSON.parse(key);return kind==='preference'&&typeof id==='string'&&id.startsWith('body-care-v2-book:'+user+':')}catch{return false}};
  async function readConflicts(){
    const archived=await conflictRows(),rows=await remoteRows(),current=new Map(rows.map(x=>[x.payload.key,x]));
    return archived.filter(x=>!x.payload.resolvedAt&&x.payload.key).map(x=>({id:x.record_key,revision:x.revision,key:x.payload.key,archived:x.payload,archivedAt:x.updated_at,current:current.get(x.payload.key)?.payload||null,currentAt:current.get(x.payload.key)?.updated_at||null,currentRevision:current.get(x.payload.key)?.revision??null,currentId:current.get(x.payload.key)?.record_key||null,canChoose:isGenreBook(x.payload.key)}));
  }
  function chooseConflict(item,choice){
    const task=tail.then(async()=>{
      if(stopped||!isGenreBook(item.key)||!['current','archived'].includes(choice))throw Error('장르 북만 안전하게 선택할 수 있어요.');
      const start=activity,guard=()=>!stopped&&activity===start;
      const latest=(await readConflicts()).find(x=>x.id===item.id);
      if(!latest||latest.revision!==item.revision||latest.currentRevision!==item.currentRevision)throw Error('다른 기기에서 변경됐어요. 목록을 다시 확인해 주세요.');
      const selected=choice==='current'?latest.current:latest.archived;
      if(!selected||selected.hash===null||selected.deleted||!latest.currentId)throw Error('삭제 버전은 이 화면에서 적용하지 않아요.');
      if(!await verifiedBook(selected))throw Error('백업 내용 검증 불일치 · 정렬 후에도 해시가 달라요. 원본을 유지했어요.');
      if(latest.current?.hash&&!await verifiedBook(latest.current))throw Error('서버 버전 검증 불일치 · 원본 유지');
      const local=await device.read(),pending=new Map(),value=local.has(item.key)?await media.pack(local.get(item.key),pending):null;
      const localHash=local.has(item.key)?await fingerprint(value):null;
      if(localHash!==null&&localHash!==latest.current?.hash&&localHash!==latest.archived.hash&&await bookHash(value)!==await bookHash(latest.current?.value)&&await bookHash(value)!==await bookHash(latest.archived.value))throw Error('이 기기에 새로운 수정이 있어요. 먼저 백업하고 다시 비교해 주세요.');
      const restored=await media.unpack(selected.value);
      const candidate=new Map(local);candidate.set(item.key,restored);
      if(device.incomplete?.(candidate)?.has(item.key))throw Error('선택한 북의 사진 원본이 이 기기에 부족해요. 기존 자료는 변경하지 않았어요.');
      if(!guard())throw Error('처리 중 수정이 감지됐어요. 다시 시도해 주세요.');
      if(localHash!==null)await archiveConflict(item.key,localHash,value,pending);
      if(latest.current?.hash!==null&&latest.current?.hash!==undefined)await archiveConflict(item.key,latest.current.hash,latest.current.value,new Map());
      if(!guard())throw Error('처리 중 수정이 감지됐어요. 다시 시도해 주세요.');
      if(choice==='archived'&&selected.hash!==latest.current.hash){
        const result=checked(await client.from(table).update({payload:{key:item.key,hash:selected.hash,deleted:false,value:selected.value}}).eq('user_id',user).eq('record_key',latest.currentId).eq('revision',latest.currentRevision).select('revision').maybeSingle());
        if(!result)throw Error('서버 버전이 바뀌었어요. 다시 비교해 주세요.');
      }
      if(!guard())throw Error('서버 버전은 보존됐어요. 기기 변경이 감지되어 적용을 중단했어요.');
      await device.apply([[item.key,restored]],false,guard);
      if(!guard())throw Error('기기 변경을 감지했어요. 다시 확인해 주세요.');
      const actual=await device.read(),packed=await media.pack(actual.get(item.key),new Map());
      if(await fingerprint(packed)!==selected.hash)throw Error('기기 적용 검증 실패. 서버의 두 버전은 보존돼 있어요.');
      const baseline=markers();baseline.set(item.key,selected.hash);checkpoint(baseline);const semantic=semanticMarkers();semantic.set(item.key,{wire:selected.hash,content:await bookHash(selected.value)});semanticCheckpoint(semantic);
      // Retain every archived payload; only mark versions explicitly compared as resolved.
      const archives=await conflictRows();
      for(const row of archives.filter(x=>x.payload.key===item.key&&[latest.current?.hash,latest.archived.hash].includes(x.payload.hash)&&!x.payload.resolvedAt)){
        checked(await client.from(table).update({payload:{...row.payload,resolvedAt:new Date().toISOString(),selectedHash:selected.hash}}).eq('user_id',user).eq('record_key',row.record_key).eq('revision',row.revision).select('revision').maybeSingle());
      }
      onRestored?.();schedule();
    });
    tail=task.catch(()=>{});return task;
  }

  async function sync(pull, canRestore) {
    if (stopped) return lastStatus;
    if (navigator.onLine === false) return show('pending');
    const startActivity = activity;
    const allowRestore = () => !stopped && canRestore() && activity === startActivity;
    const local = await device.read();
    if (stopped) return lastStatus;
    const baseline = markers();
    const semantic=semanticMarkers();
    const rows = await remoteRows();
    if (stopped) return lastStatus;

    const remote = new Map(rows.map(row => [row.payload.key, row]));
    const keys = new Set([...local.keys(), ...remote.keys(), ...baseline.keys()]);
    progress = { phase: pull ? 'restore' : 'backup', total: keys.size, processed: 0, confirmed: 0, groups: {}, error: null };
    show(pull ? 'loading' : 'saving');
    // Previously verified plain records can be compared without hashing or packing.
    // Never trust a checkpoint alone: require the actual local value and server payload.
    function quickEqual(localValue, wire) {
      if (localValue instanceof Blob || wire?.flowFile) return false;
      if (typeof localValue === 'string' && /^data:image\//i.test(localValue)) return false;
      if (localValue === null || wire === null || typeof localValue !== 'object' || typeof wire !== 'object') return localValue === wire;
      if (Array.isArray(localValue) !== Array.isArray(wire)) return false;
      const a=Object.keys(localValue).filter(k=>localValue[k]!==undefined), b=Object.keys(wire);
      return a.length===b.length && a.every(k=>Object.prototype.hasOwnProperty.call(wire,k)&&quickEqual(localValue[k],wire[k]));
    }
    const groupFor = key => { try { const [kind,id]=JSON.parse(key); if(kind==='genre-image'||kind==='safe-image')return '사진'; if(kind==='preference'&&String(id).includes('book:'))return '장르 북'; if(kind==='safe-book'||kind==='safe-history')return '북 및 이력'; return '기타 기록'; } catch{return '기타 기록';} };
    const resumed = new Set();
    for(const key of (pull?keys:[])){
      const row=remote.get(key);
      if(!row||row.payload.deleted||!row.payload.hash||baseline.get(key)!==row.payload.hash||!local.has(key)||device.removal?.(key))continue;
      if(!quickEqual(local.get(key),row.payload.value))continue;
      resumed.add(key);
      const g=progress.groups[groupFor(key)] ||= {processed:0,confirmed:0};
      g.processed++;g.confirmed++;progress.processed++;progress.confirmed++;
    }
    show(pull?'loading':'saving');
    let lastProgressAt=0, checkpointCount=0;
    const missingBatch=[];
    const durableBaseline=new Map(baseline), durableSemantic=new Map(semantic);
    const changes = [];
    const acknowledged = [];
    async function flushMissing(){
      if(!missingBatch.length)return;
      if(!allowRestore())return;
      const batch=missingBatch.splice(0);
      await device.apply(batch.map(x=>[x.key,x.value]),true,allowRestore);
      if(!allowRestore())return;
      for(const x of batch){
        durableBaseline.set(x.key,x.hash);
        if(x.semantic)durableSemantic.set(x.key,x.semantic);
        progress.confirmed++;progress.groups[x.group].confirmed++;
      }
      checkpoint(durableBaseline);semanticCheckpoint(durableSemantic);
    }
    let conflict = false, refresh = false;

    const incomplete = pull ? new Set() : (device.incomplete?.(local) || new Set());
    if (incomplete.size) requireRestore();
    const isImage = key => key.startsWith('["genre-image"') || key.startsWith('["safe-image"');
    for (const key of [...keys].sort((a,b) => Number(isImage(b)) - Number(isImage(a)))) {
      if(resumed.has(key))continue;
      if(missingBatch.length>=32){await flushMissing();if(!allowRestore())return show('refresh');}
      const group = groupFor(key);
      const g = progress.groups[group] ||= { processed: 0, confirmed: 0 };
      let verified = false;
      try {
      if (incomplete.has(key)) continue;
      if (stopped) return lastStatus;
      const recordKey = prefix + await fingerprint(key);
      const current = remote.get(key);
      if (current && current.record_key !== recordKey) throw new Error('계정 기록 주소가 일치하지 않아요.');
      const previous = baseline.get(key);
      const removal = device.removal?.(key);
      if (pull && (!current || removal)) continue;
      if (pull && !allowRestore()) return show('refresh');
      const pending = new Map();
      const value = local.has(key) ? await media.pack(local.get(key), pending) : null;
      const missing = !local.has(key);
      const localMark = missing ? null : await fingerprint(value);
      const serverMark = current?.payload?.deleted ? null : current?.payload?.hash ?? null;

      const book=isGenreBook(key);
      const localContent=book&&!missing?await bookHash(value):null;
      const serverContent=book&&serverMark!==null&&await verifiedBook(current.payload)?await bookHash(current.payload.value):null;
      const priorContent=semantic.get(key);
      const semanticBaseline=book&&priorContent&&priorContent.wire===previous?priorContent.content:null;
      const sameContent=book&&localContent!==null&&serverContent!==null&&localContent===serverContent;
      const localUnchanged=localMark===previous||(book&&semanticBaseline!==null&&localContent===semanticBaseline);
      const serverUnchanged=serverMark===previous||(book&&semanticBaseline!==null&&serverContent===semanticBaseline);
      if(book&&sameContent){
        verified=true;baseline.set(key,serverMark);semantic.set(key,{wire:serverMark,content:serverContent});
      } else if (localMark === serverMark) {
        verified = true;
        if (!pull && removal) acknowledged.push(removal);
        if (localMark === null) baseline.delete(key);
        else baseline.set(key, localMark);
        if(book&&localContent!==null)semantic.set(key,{wire:localMark,content:localContent});
      } else if ((missing && !removal) || localUnchanged) {
        if (!pull || !allowRestore()) { refresh = true; requireRestore(); continue; }
        if(book&&serverMark!==null&&serverContent===null)throw Error('장르 북 서버 내용 검증 불일치');
        const restored = serverMark === null ? undefined : await media.unpack(current.payload.value);
        // Save missing records incrementally, so a later interruption does not discard downloaded photos.
        const nextValue=book?keepBookNav(restored,local.get(key)):restored;
        if(!allowRestore())return show('refresh');
        if(missing&&restored!==undefined){
          if(isImage(key)){
            await device.apply([[key,nextValue]],true,allowRestore);
            if(!allowRestore())return show('refresh');
            verified=true;
          }else missingBatch.push({key,value:nextValue,hash:serverMark,group,semantic:book&&serverContent!==null?{wire:serverMark,content:serverContent}:null});
        }else changes.push([key,nextValue]);
        if(book&&serverContent!==null)semantic.set(key,{wire:serverMark,content:serverContent});
        if (serverMark === null) baseline.delete(key);
        else baseline.set(key, serverMark);
      } else if (pull) {
        continue;
      } else if (!current || serverUnchanged) {
        await media.upload(pending);
        if (stopped) return lastStatus;
        const payload = { key, hash: localMark, deleted: missing, value };
        if (current) {
          const updated = checked(await client.from(table).update({ payload })
            .eq('user_id', user).eq('record_key', recordKey).eq('revision', current.revision)
            .select('revision').maybeSingle());
          if (!updated) { await archiveConflict(key, localMark, value, pending); conflict = true; continue; }
        } else {
          const result = await client.from(table).insert({ user_id: user, record_key: recordKey, payload });
          if (result.error?.code === '23505') { await archiveConflict(key, localMark, value, pending); conflict = true; continue; }
          checked(result);
        }
        if (removal) acknowledged.push(removal);
        if (missing) baseline.delete(key);
        else baseline.set(key, localMark);
        if(book&&localContent!==null)semantic.set(key,{wire:localMark,content:localContent});
        checkpoint(baseline);
        verified = true;
      } else {
        await archiveConflict(key, localMark, value, pending);
        conflict = true;
      }
      } finally {
        progress.processed++; g.processed++;
        if (verified) { progress.confirmed++; g.confirmed++; }
        if(verified){
          if(baseline.has(key))durableBaseline.set(key,baseline.get(key));else durableBaseline.delete(key);
          if(semantic.has(key))durableSemantic.set(key,semantic.get(key));else durableSemantic.delete(key);
          if(pull){if(isImage(key)||++checkpointCount%32===0){checkpoint(durableBaseline);semanticCheckpoint(durableSemantic);}}
          else {checkpoint(baseline);if(isGenreBook(key))semanticCheckpoint(semantic);}
        }
        progress.groups = { ...progress.groups, [group]: { ...g } };
        if(Date.now()-lastProgressAt>=120 || progress.processed===progress.total){lastProgressAt=Date.now();show(pull ? 'loading' : 'saving');}
      }
    }

    if (stopped) return lastStatus;
    if (pull && !allowRestore()) return show('refresh');
    if(pull){await flushMissing();if(!allowRestore())return show('refresh');}
    if (changes.length) {
      await device.apply(changes,false,allowRestore);
      if (!allowRestore()) return show('refresh');
      onRestored?.();
    }
    if(pull)onRestored?.();
    localStorage.setItem(markersKey, JSON.stringify(Object.fromEntries(baseline)));
    semanticCheckpoint(semantic);
    for (const acknowledge of acknowledged) acknowledge();
    const status = pull || activity !== startActivity ? 'saving' : conflict ? 'conflict' : incomplete.size ? 'incomplete' : refresh ? 'refresh' : 'saved';
    if (status === 'saved') { try { localStorage.setItem(successKey, new Date().toISOString()); } catch {} }
    return show(status);
  }

  function run(pull, canRestore = () => false) {
    if (stopped) return Promise.resolve(lastStatus);
    clearTimeout(retryTimer);
    const next = tail.then(() => sync(pull, canRestore)).catch(error => {
      console.warn('Account sync:', error.message);
      progress = { ...progress, error: error.message || '연결 오류' };
      return show('pending');
    });
    tail = next;
    next.then(status => {
      if (!stopped && status === 'pending' && navigator.onLine !== false) {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => run(false), 30000);
      }
    });
    return next;
  }

  function schedule() {
    if (stopped) return;
    clearTimeout(timer);
    show('saving');
    timer = setTimeout(() => run(false), halfSecond);
  }
  function onChange() { activity += 1; schedule(); }
  function onVisible() {
    if (document.visibilityState === 'visible') schedule();
  }
  function onStorage(event) {
    if (event.key !== markersKey && !/^flow-account-(baseline|file|success|book-content|restore-needed):/.test(event.key || '')) onChange();
  }
  window.addEventListener(changeEvent, onChange);
  window.addEventListener('online', schedule);
  window.addEventListener('storage', onStorage);
  document.addEventListener('visibilitychange', onVisible);

  return {
    readConflicts, chooseConflict,
    async start(canRestore, onReady = () => {}) {
      if (await canStartFromDevice()) {
        if (stopped) return;
        // Returning devices open immediately; backup only, so no mounted editor can be overwritten.
        // If the server has newer records, require a blocking restore on the next launch.
        onReady();
        await run(false);
        return;
      }
      if (stopped) return;
      const status = await run(true, canRestore);
      if (stopped) return;
      if (status === 'saving') { try { localStorage.removeItem(restoreNeededKey); } catch {} }
      else requireRestore();
      if (status !== 'pending') schedule();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(retryTimer);
      window.removeEventListener(changeEvent, onChange);
      window.removeEventListener('online', schedule);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisible);
    }
  };
}

export const accountSyncLabel = {
  loading: '계정 기록 확인 중…',
  saving: '계정에 저장 중…',
  saved: '계정 저장 완료',
  pending: '계정 연결 실패 · 기기에 보관됨',
  conflict: '다른 기기의 변경과 겹쳐 두 버전을 계정에 보관했어요',
  incomplete: '이 기기에서 원본을 찾을 수 없는 사진이 있어요',
  refresh: '다른 기기 변경 있음 · 다시 열면 적용'
};

export const compactAccountSyncLabel = {
  loading: '계정 확인 중',
  saving: '백업 중',
  saved: '백업 완료',
  pending: '백업 대기',
  conflict: '두 버전 보관',
  incomplete: '일부 사진 확인 필요',
  refresh: '새 기록 있음'
};
