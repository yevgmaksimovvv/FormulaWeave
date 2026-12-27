/** @import {Template, FormulaFormat} from '../contracts/formula.js' */
import {faces, isFormat, isRecord} from '../contracts/input.js';
import {digest, limits} from '../library/snapshot.js';
import {access, Conflict, InvalidRecord} from './database.js';

/** @typedef {Readonly<Pick<Template, 'source'|'variant'|'color'> & {format:FormulaFormat|'auto'}>} Draft */

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;

/** @param {string} id */
function checkId(id) {
  if (typeof id !== 'string' || !uuid.test(id)) throw new InvalidRecord();
}

// A draft may be blank or incomplete. No tree, host fields or targeting data.
/** @param {unknown} value @returns {Draft} */
export function detached(value) {
  if (!isRecord(value) || Object.keys(value).length !== 4) throw new InvalidRecord();
  const {source, format, variant, color} = value;
  if (typeof source !== 'string' || source.length > limits.source ||
      !(format === 'auto' || isFormat(format)) ||
      !(color === null || typeof color === 'string' && /^#[\dA-F]{6}$/u.test(color))) {
    throw new InvalidRecord();
  }
  const face = faces.find(item => item === variant);
  if (!face && variant !== null) throw new InvalidRecord();
  return Object.freeze({source, format, variant:face ?? null, color});
}

/** @param {string} key @param {string} revision @param {Draft | null} value */
async function encode(key, revision, value) {
  const data = {version:1, revision, value};
  return JSON.stringify({...data, checksum:await digest({key, data})});
}

/** @param {string} key @param {string} text */
async function decode(key, text) {
  if (text.length > limits.bytes) throw new InvalidRecord();
  let data;
  try { data = JSON.parse(text); }
  catch { throw new InvalidRecord(); }
  if (data?.version !== 1) throw new InvalidRecord();
  checkId(data.revision);
  const value = data.value === null ? null : detached(data.value);
  if (await encode(key, data.revision, value) !== text) throw new InvalidRecord();
  return value;
}

// Compare the entire record, including the revision of an empty slot.
// Deleting the key would let an old reader mistake a cleared slot for a new one.
/** @param {string} key @param {AbortSignal} signal */
async function load(key, signal) {
  signal.throwIfAborted();
  const [before] = await access([key]);
  const value = before === undefined ? null : await decode(key, before);
  signal.throwIfAborted();

  /** @param {Draft | null} value */
  function plan(value) {
    const revision = crypto.randomUUID();
    /** @param {() => boolean} [allowed] */
    async function commit(allowed) {
      const next = await encode(key, revision, value);
      await access([key], ([current], table) => {
        signal.throwIfAborted();
        if (allowed && !allowed()) throw new Conflict('Запись остановлена.');
        if (current !== before) throw new Conflict('Черновик изменился. Откройте его заново.');
        table.put(next, key);
      });
    }
    return Object.freeze({revision, commit});
  }

  return Object.freeze({
    value,
    revision: /** @type {string|null} */ (
      before === undefined ? null : JSON.parse(before).revision
    ),
    /** @param {Draft} draft */
    prepare(draft) { return plan(detached(draft)); },
    /** @param {Draft} draft */
    async save(draft) { await plan(detached(draft)).commit(); },
    clear:() => plan(null).commit(),
  });
}

// An explicit deletion also handles an unreadable record. Keep a tombstone
// so a previously opened writer can never recreate a cleared draft.
/** @param {string} key @param {AbortSignal} signal */
async function discard(key,signal) {
  signal.throwIfAborted();
  const next=await encode(key,crypto.randomUUID(),null);
  /** @type {string|undefined} */
  let before;
  try {
    [before]=await access([key]);
  } catch(error) {
    if(!(error instanceof InvalidRecord)) throw error;
    await access([key+':cleanup'],(_,table)=>{
      signal.throwIfAborted();
      const request=table.openCursor(key);
      request.onsuccess=()=>{
        try {
          const cursor=request.result;
          if(signal.aborted || !cursor || typeof cursor.value==='string') {
            table.transaction.abort();
            return;
          }
          table.put(next,key);
        } catch {table.transaction.abort();}
      };
    });
    return;
  }
  await access([key],([current],table)=>{
    signal.throwIfAborted();
    if(current!==before) throw new Conflict('Черновик изменился.');
    table.put(next,key);
  });
}

// Callers supply random local scope IDs, never paths, host IDs or selections.
// The document itself lives only as long as this in-memory scope.
/**
 * @template T
 * @param {string} documentScope
 * @param {T} data
 */
export function openDocumentScope(documentScope, data) {
  checkId(documentScope);
  const lifetime = new AbortController();
  /** @type {T | undefined} */
  let current = data;
  return Object.freeze({
    get document() { return current; },
    close() {
      lifetime.abort();
      current = undefined;
    },
    /** @param {string} windowScope */
    async discard(windowScope) {
      checkId(windowScope);
      const key='draft:'+await digest([documentScope,windowScope]);
      await discard(key,lifetime.signal);
    },
    /** @param {string} windowScope */
    async draft(windowScope) {
      checkId(windowScope);
      return load('draft:' + await digest([documentScope, windowScope]), lifetime.signal);
    },
  });
}
