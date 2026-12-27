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
function detached(value) {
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

/** @param {string} key @param {string} revision @param {Draft} value */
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
  const value = detached(data.value);
  if (await encode(key, data.revision, value) !== text) throw new InvalidRecord();
  return value;
}

// No automatic writes. A successful load returns the only handle that may
// replace or remove that exact revision. An old handle cannot revive a deletion.
/** @param {string} key @param {AbortSignal} signal */
async function load(key, signal) {
  signal.throwIfAborted();
  const [before] = await access([key]);
  const value = before === undefined ? null : await decode(key, before);
  signal.throwIfAborted();
  let used = false;

  /** @param {string} [next] */
  async function change(next) {
    await access([key], ([current], table) => {
      signal.throwIfAborted();
      if (used || current !== before) throw new Conflict('Черновик изменился. Откройте его заново.');
      if (next === undefined) table.delete(key);
      else table.put(next, key);
    });
    used = true;
  }

  return Object.freeze({
    value,
    /** @param {Draft} draft */
    async save(draft) { await change(await encode(key, crypto.randomUUID(), detached(draft))); },
    clear:() => change(),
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
    async draft(windowScope) {
      checkId(windowScope);
      return load('draft:' + await digest([documentScope, windowScope]), lifetime.signal);
    },
  });
}
