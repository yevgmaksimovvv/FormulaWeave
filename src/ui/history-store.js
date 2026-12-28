import { access, Conflict, InvalidRecord } from '../storage/database.js';
import { detached } from '../storage/drafts.js';
import { digest } from '../library/snapshot.js';

const prefix = 'history:word:1:';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
function historyKey(pageId) {
  if (pageId === null) return 'history:1';
  if (typeof pageId !== 'string' || !uuid.test(pageId)) throw new InvalidRecord();
  return prefix + pageId;
}
export const limit = 10;
const maxSource = 65536;
const stale = () => new Conflict('История изменилась в другом окне. Обновите список.');

export function fileEntry(kind, path) {
  const name = String(path).split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
  return {kind, time:Date.now(), name};
}

function entry({kind, time, value, name} = {}) {
  if (!Number.isSafeInteger(time) || time <= 0 || time > 8640000000000000) throw new InvalidRecord();
  if (kind === 'version') {
    const draft = detached(value);
    if (!draft.source || draft.source.length > maxSource) throw new InvalidRecord();
    return {kind, time, value:draft};
  }
  if (!['docx','formula'].includes(kind) || typeof name !== 'string' || !name ||
      name.length > 255 || name !== fileEntry(kind, name).name) throw new InvalidRecord();
  return {kind, time, name};
}

async function encode(key, {revision, enabled, items}) {
  const data = {revision, enabled, items:items.map(entry)};
  return JSON.stringify({...data, checksum:await digest({key, data})});
}

// Every change replaces exactly the snapshot that was read. A clear leaves
// a new revision, even if the empty list looks identical to an earlier one.
export async function readHistory(pageId = null) {
  const key = historyKey(pageId);
  let raw;
  try { [raw] = await access([key]); }
  catch (error) {
    if (!(error instanceof InvalidRecord)) throw error;
    return {pageId, damaged:true, wrongType:true, enabled:false, items:[]};
  }
  if (raw === undefined) return {pageId, raw, enabled:false, items:[]};
  try {
    if (raw.length > 4_000_000) throw new InvalidRecord();
    const data = JSON.parse(raw);
    if (typeof data?.revision !== 'string' || data.revision.length !== 36 ||
        typeof data.enabled !== 'boolean' || !Array.isArray(data.items) ||
        data.items.length > limit || data.items.some(item => !item)) throw new InvalidRecord();
    if (await encode(key, data) !== raw) throw new InvalidRecord();
    return {pageId, raw, enabled:data.enabled, items:data.items};
  } catch (error) {
    if (error instanceof InvalidRecord || error instanceof SyntaxError) {
      return {pageId, raw, damaged:true, enabled:false, items:[]};
    }
    throw error;
  }
}

export async function writeHistory(before, items, enabled = before.enabled) {
  if (before.damaged && (items.length || enabled)) throw new InvalidRecord();
  const key = historyKey(before.pageId);
  const next = {pageId:before.pageId, enabled, items:items.slice(0, limit)};
  if (before.wrongType) {
    // access() deliberately rejects non-string contents. Reopen this one
    // slot in a write transaction and never delete a now-readable record.
    let discarded = false;
    await access([prefix], (_, table) => {
      const request = table.openCursor(key);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || typeof cursor.value === 'string') return;
        cursor.delete();
        discarded = true;
      };
    });
    if (!discarded) throw stale();
    return {...next,raw:undefined};
  }
  const raw = before.pageId !== null && !enabled && !next.items.length ? undefined :
    await encode(key, {...next, revision:crypto.randomUUID()});
  await access([key], ([actual], table) => {
    if (actual !== before.raw) throw stale();
    if (raw === undefined) table.delete(key);
    else table.put(raw, key);
  });
  return {...next, raw};
}

export async function currentHistory(before) {
  const key = historyKey(before.pageId);
  const [actual] = await access([key]);
  if (actual !== before.raw) throw stale();
}


// Each panel owns a fresh UUID for its entire life. A held lease excludes
// its slot even from the explicit archive view. Never wait for a live panel.
export function whileClosed(pageId, action, skip = false) {
  if (pageId === null) throw new InvalidRecord();
  historyKey(pageId);
  return navigator.locks.request('fw.draft-page.' + pageId, {ifAvailable:true}, lock => {
    if (lock) return action();
    if (!skip) throw stale();
  });
}

export async function closedHistory(pageId) {
  if (pageId === null) throw new InvalidRecord();
  historyKey(pageId);
  let keys;
  await access([prefix], (_, table) => {
    keys = table.getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff'));
  });
  const snapshots = [];
  for (const key of keys.result) {
    const id = key.slice(prefix.length);
    if (!uuid.test(id) || id === pageId) continue;
    const snapshot = await whileClosed(id, () => readHistory(id), true);
    if (snapshot?.items.length || snapshot?.damaged) snapshots.push(snapshot);
  }
  return snapshots.sort((a,b) => (b.items[0]?.time ?? 0) - (a.items[0]?.time ?? 0));
}
