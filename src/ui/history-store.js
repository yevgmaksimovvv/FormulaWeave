import { access, Conflict, InvalidRecord } from '../storage/database.js';
import { detached } from '../storage/drafts.js';
import { digest } from '../library/snapshot.js';

const key = 'history:1';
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

async function encode({revision, enabled, items}) {
  const data = {revision, enabled, items:items.map(entry)};
  return JSON.stringify({...data, checksum:await digest({key, data})});
}

// Every change replaces exactly the snapshot that was read. A clear leaves
// a new revision, even if the empty list looks identical to an earlier one.
export async function readHistory() {
  const [raw] = await access([key]);
  if (raw === undefined) return {raw, enabled:false, items:[]};
  try {
    if (raw.length > 4_000_000) throw new InvalidRecord();
    const data = JSON.parse(raw);
    if (typeof data?.revision !== 'string' || data.revision.length !== 36 ||
        typeof data.enabled !== 'boolean' || !Array.isArray(data.items) ||
        data.items.length > limit || data.items.some(item => !item)) throw new InvalidRecord();
    if (await encode(data) !== raw) throw new InvalidRecord();
    return {raw, enabled:data.enabled, items:data.items};
  } catch (error) {
    if (error instanceof InvalidRecord || error instanceof SyntaxError) {
      return {raw, damaged:true, enabled:false, items:[]};
    }
    throw error;
  }
}

export async function writeHistory(before, items, enabled = before.enabled) {
  if (before.damaged && (items.length || enabled)) throw new InvalidRecord();
  const next = {enabled, items:items.slice(0, limit)};
  const raw = await encode({...next, revision:crypto.randomUUID()});
  await access([key], ([actual], table) => {
    if (actual !== before.raw) throw stale();
    table.put(raw, key);
  });
  return {...next, raw};
}

export async function currentHistory(before) {
  const [actual] = await access([key]);
  if (actual !== before.raw) throw stale();
}
