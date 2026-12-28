import { openDocumentScope, detached } from '../storage/drafts.js';
import { access, Conflict, InvalidRecord } from '../storage/database.js';

const root = 'fw.draft1.';
const off = root + 'off';
const journal = k => 'fw.pending1.' + k;
const id = () => crypto.randomUUID();
const uuid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const validId = new RegExp('^' + uuid + '$');
const pattern = new RegExp('^fw\\.draft1\\.(web|word|docx)\\.(\\d{13})\\.(' + uuid + ')\\.(' + uuid + ')$');
const names = { web:'Редактор', word:'Word', docx:'DOCX' };
const stale = () => new Conflict('Черновик изменён или удалён. Обновите список.');

function parts(k) {
  const match = typeof k === 'string' && pattern.exec(k);
  if (!match) throw new InvalidRecord();
  return match;
}
function live(k) {
  if (localStorage.getItem(k) !== '1') throw stale();
}
function keys() {
  const result = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && pattern.test(k)) result.push(k);
  }
  return result;
}
async function locked(k, fn) {
  const [, , , doc, win] = parts(k);
  return navigator.locks.request(k, async () => {
    const scope = openDocumentScope(doc, null);
    try { return await fn(scope, win); }
    finally { scope.close(); }
  });
}

export function enabled() {
  const flag = localStorage.getItem(off);
  if (flag === null || flag === '0') return true;
  if (flag === '1') return false;
  throw new InvalidRecord();
}
export function enable(on) { localStorage.setItem(off, on ? '0' : '1'); }
export const directoryEvent = e => e.key === null || e.key.startsWith(root);

const pageLock = page => 'fw.draft-page.' + page;

// Each Word page claims a fresh UUID before it can create a marker.
// The browser releases the lock when the owning context disappears.
function claim(page) {
  return new Promise((resolve, reject) => {
    if (!validId.test(page)) throw Error('Нет идентификатора окна.');
    navigator.locks.request(pageLock(page), {ifAvailable:true}, lock => {
      if (!lock) throw Error('Идентификатор окна занят.');
      resolve();
      return new Promise(() => {});
    }).catch(reject);
  });
}

export function draftStore(page) {
  const ready = page === null ? Promise.resolve() : claim(page);
  ready.catch(() => {});

  async function visible() {
    await ready;
    const all = keys();
    if (page === null) return all;
    const {held} = await navigator.locks.query();
    const active = new Set(held.map(lock => lock.name));
    if (!active.has(pageLock(page))) throw Error('Окно закрыто.');
    return all.filter(k => {
      const owner = parts(k)[4];
      return owner === page || !active.has(pageLock(owner));
    });
  }

  return {
    async probe() {
      await ready;
      await probe();
      return records(await visible()).length;
    },
    async records() { return records(await visible()); },
    async resumeDeletes() { await resumeDeletes(await visible()); },
    writer:kind => writer(kind, page),
    ready,
  };
}

async function probe() {
  if (!navigator.locks || !crypto.subtle) throw Error('Хранилище недоступно.');
  const k = 'fw.probe.' + id();
  localStorage.setItem(k, '1');
  localStorage.removeItem(k);
  await access([k], (_, table) => {
    table.put('1', k);
    table.delete(k);
  });
}

function records(visible) {
  const result = [];
  for (const k of visible) {
    const marker = localStorage.getItem(k);
    if (marker === '-' || marker === null) continue;
    const [, kind, time, doc] = parts(k);
    const label = names[kind] + ' · ' + new Date(+time).toLocaleString() + ' · ' + doc.slice(0, 6);
    const raw = localStorage.getItem(journal(k));
    const same = () => localStorage.getItem(k) === marker && localStorage.getItem(journal(k)) === raw;
    result.push({ k, time:+time, label, damaged:marker !== '1', same,
      read:() => read(k), erase:() => erase(k, same) });
  }
  return result.sort((a, b) => b.time - a.time);
}

function pack(k, base, flight, value) {
  return JSON.stringify([1, k, base, flight, value]);
}

function decode(k, raw, slot) {
  if (!raw) throw new InvalidRecord();
  if (validId.test(raw)) {
    if (slot.revision !== raw || !slot.value) throw stale();
    return { value:slot.value, pending:false };
  }
  let data;
  try { data = JSON.parse(raw); } catch { throw new InvalidRecord(); }
  if (!Array.isArray(data) || data.length !== 5) throw new InvalidRecord();
  const [version, key, base, flight, input] = data;
  const valid = v => v === null || typeof v === 'string' && validId.test(v);
  if (version !== 1 || key !== k || !valid(base) || !valid(flight)) throw new InvalidRecord();
  const value = detached(input);
  if (raw !== pack(k, base, flight, value)) throw new InvalidRecord();
  if (slot.revision !== base && !(flight && slot.revision === flight)) throw stale();
  if (slot.revision && !slot.value) throw stale();
  return { value, pending:true };
}

function read(k) {
  return locked(k, async (scope, win) => {
    live(k);
    const slot = await scope.draft(win);
    live(k);
    const raw = localStorage.getItem(journal(k));
    return {
      ...decode(k, raw, slot),
      current:() => localStorage.getItem(k) === '1' && localStorage.getItem(journal(k)) === raw,
    };
  });
}

// The directory entry is the authority for deletion. Only a new UUID
// pair can open a new slot. No writer updates an existing marker.
async function finishDelete(k) {
  return locked(k, async (scope, win) => {
    if (localStorage.getItem(k) !== '-') return;
    await scope.discard(win);
    localStorage.removeItem(journal(k));
    localStorage.removeItem(k);
  });
}

async function erase(k, same) {
  parts(k);
  if (localStorage.getItem(k) === null || (same && !same())) throw stale();
  localStorage.setItem(k, '-');
  localStorage.removeItem(journal(k));
  await finishDelete(k);
}

async function resumeDeletes(visible) {
  let failure;
  for (const k of visible.filter(k => localStorage.getItem(k) === '-')) {
    try {
      localStorage.removeItem(journal(k));
      await finishDelete(k);
    } catch (error) { failure ??= error; }
  }
  if (failure) throw failure;
}

function writer(kind, page) {
  if (!Object.hasOwn(names, kind)) throw new InvalidRecord();
  const k = root + [kind, Date.now(), id(), page ?? id()].join('.');
  const key = journal(k);
  let base = null, flight = null, previous = null;
  let latest = null, running = null, started = false, stopped = false;

  function write(raw) {
    live(k);
    if (localStorage.getItem(key) !== previous) throw stale();
    localStorage.setItem(key, raw);
    previous = raw;
    if (localStorage.getItem(k) !== '1') {
      localStorage.removeItem(key);
      throw stale();
    }
  }

  const writable = () => !stopped && enabled() && localStorage.getItem(k) === '1';
  async function drain() {
    try {
      while (latest) {
        // One active transaction and one replaceable pending input.
        await new Promise(resolve => setTimeout(resolve, 60));
        if (!writable()) throw stale();
        await locked(k, async (scope, win) => {
          if (!writable()) throw stale();
          const slot = await scope.draft(win);
          if (!writable()) throw stale();
          if (slot.revision !== base) throw stale();
          const value = latest;
          const plan = slot.prepare(value);
          // Both revisions can be present if the tab closes during commit.
          write(pack(k, base, plan.revision, value));
          flight = plan.revision;
          latest = null;
          await plan.commit(writable);
          base = flight;
          flight = null;
          live(k);
          if (!latest) write(base);
        });
      }
      return true;
    } catch (error) {
      stopped = true;
      throw error;
    } finally { running = null; }
  }

  function save(input) {
    if (stopped || !enabled()) throw stale();
    const value = detached(input);
    if (!started) {
      if (localStorage.getItem(k) !== null || localStorage.getItem(key) !== null) throw stale();
      localStorage.setItem(k, '1');
    }
    try { write(pack(k, base, flight, value)); }
    catch (error) {
      if (!started && localStorage.getItem(k) === '1') localStorage.removeItem(k);
      stopped = true;
      throw error;
    }
    started = true;
    latest = value;
    return running ??= drain();
  }

  return Object.freeze({ k, save, erase:() => erase(k), stop() { stopped = true; }, get removed() { return started && localStorage.getItem(k) !== '1'; }, get started() { return started; } });
}
