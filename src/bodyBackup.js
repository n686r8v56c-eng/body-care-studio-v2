import { bodyAccountDevice } from './accountDevice.js';

const bucket = 'body-care-technique-images';
const practiceTable = 'body_care_practice_logs';
const ownPath = (path,user) => typeof path === 'string' && path.startsWith(user + '/') &&
  /^[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9_.-]+\.(jpg|png|webp)$/i.test(path);

function pathsIn(data,user) {
  const paths = new Set();
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (ownPath(value.imagePath,user)) paths.add(value.imagePath);
    for (const child of Object.values(value)) visit(child);
  }
  visit(data);
  return paths;
}

function encode(blob) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ mime: blob.type, bytes: reader.result.split(',')[1] });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function decode({ mime, bytes }) {
  if (typeof bytes !== 'string' || (mime && !/^image\/[a-z0-9.+-]+$/i.test(mime))) {
    throw Error('백업 사진 형식이 올바르지 않아요.');
  }
  return new Blob([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], { type: mime });
}

export async function readPracticeEntries(db,user) {
  const rows = [];
  for (let offset=0; ; offset+=500) {
    const { data,error } = await db.from(practiceTable).select('entry_key,practice_date,category,duration_seconds')
      .eq('user_id',user).order('entry_key').range(offset,offset+499);
    if (error) throw error;
    rows.push(...data);
    if (data.length<500) return rows;
  }
}

export async function exportBodyBackup(db,user,data,pendingPractice) {
  const device = bodyAccountDevice(user);
  const snapshot = await device.read();
  if (device.incomplete(snapshot).size) throw Error('일부 북의 사진 원본을 이 기기에서 찾을 수 없어요.');
  const records = [];
  for (const [key,value] of snapshot) {
    records.push(value instanceof Blob ? {key,image:await encode(value)} : {key,value});
  }
  const techniqueImages = [];
  const practice = [...pendingPractice];
  if (db) {
    const storage = db.storage.from(bucket);
    for (const path of pathsIn(data,user)) {
      const { data:blob,error } = await storage.download(path);
      if (error) throw Error('기술 사진을 내려받지 못했어요: '+error.message);
      techniqueImages.push({path,image:await encode(blob)});
    }
    practice.push(...await readPracticeEntries(db,user));
  }
  return { ...data, format:'body-care-studio-v2', exportedAt:new Date().toISOString(),
    deviceBackup:{ user, records, techniqueImages,
      practice:[...new Map(practice.map(row => [row.entry_key,row])).values()] } };
}

export async function importBodyBackup(db,user,backup) {
  if (backup.user!==user || !Array.isArray(backup.records) ||
      !Array.isArray(backup.techniqueImages) || !Array.isArray(backup.practice)) {
    throw Error('이 계정에서 내려받은 바디플로우 백업 파일을 선택해 주세요.');
  }
  const device = bodyAccountDevice(user);
  const records = new Map(backup.records.map(({key,image,value}) => [key,image ? decode(image) : value]));
  if (device.incomplete(records).size) throw Error('사진 데이터가 빠진 백업 파일이에요.');
  const existing = await device.read();
  const additions = [...records].filter(([key]) => !existing.has(key));
  const photos = backup.techniqueImages.map(({path,image}) => {
    if (!ownPath(path,user)) throw Error('사진 경로가 현재 계정과 일치하지 않아요.');
    return { path,blob:decode(image) };
  });
  if (db) {
    const storage = db.storage.from(bucket);
    for (const {path,blob} of photos) {
      const {error} = await storage.upload(path,blob,{contentType:blob.type,upsert:false});
      if (error && ![error.statusCode,error.status,error.code,error.error].some(
        value => ['409','Duplicate','ResourceAlreadyExists'].includes(String(value)))) throw error;
    }
    const practice = backup.practice.filter(row => typeof row?.entry_key === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(row.practice_date) && ['face','voice'].includes(row.category) &&
      Number.isFinite(Number(row.duration_seconds))
    ).map(({entry_key,practice_date,category,duration_seconds}) =>
      ({user_id:user,entry_key,practice_date,category,duration_seconds}));
    for (let i=0; i<practice.length; i+=200) {
      const {error} = await db.from(practiceTable).upsert(practice.slice(i,i+200),
        {onConflict:'user_id,entry_key',ignoreDuplicates:true});
      if (error) throw error;
    }
  }
  await device.apply(additions,true);
  return records.size-additions.length;
}
