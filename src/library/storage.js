import {decodeLibrary, encodeLibrary} from './catalog.js';

const key = 'catalog';
const conflict = 'В другом окне библиотека изменилась. Обновите список и повторите действие.';
const temporary = 'Хранилище недоступно. Изменения останутся только в этом окне до закрытия. Сохраните копию JSON.';

export class Conflict extends Error {
  constructor() { super(conflict); }
}

function openProfile() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('formulaweave.library', 1);
    let expired = false;
    request.onupgradeneeded = () => request.result.createObjectStore('library');
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      expired = true;
      reject(new Error('Закройте другие окна редактора и повторите действие.'));
    };
    request.onsuccess = () => {
      if (expired) request.result.close();
      else resolve(request.result);
    };
  });
}

// Compare and put are executed under the same IndexedDB write transaction.
// Success of an individual request is not enough: committing may still fail.
async function transact(expected, next) {
  const db = await openProfile();
  try {
    return await new Promise((resolve, reject) => {
      const writing = next !== undefined;
      const tx = db.transaction('library', writing ? 'readwrite' : 'readonly');
      const table = tx.objectStore('library');
      const read = table.get(key);
      let stale = false;
      read.onsuccess = () => {
        if (!writing) return;
        if (read.result !== expected) {
          stale = true;
          tx.abort();
        } else table.put(next, key);
      };
      tx.oncomplete = () => resolve(read.result);
      tx.onabort = () => reject(stale ? new Conflict() : tx.error);
    });
  } finally { db.close(); }
}

export function createStore(readFormula, transaction = transact) {
  let contents;
  let state = Object.freeze({mode:'loading', items:Object.freeze([]), message:'Открываем библиотеку…'});
  let busy = false;

  function set(mode, items, message) {
    state = Object.freeze({mode, items, message});
    return state;
  }

  async function load() {
    if (busy || (state.mode !== 'loading' && state.mode !== 'stale')) throw new Conflict();
    busy = true;
    try {
      let raw;
      try { raw = await transaction(); }
      catch { return set('memory', state.items, temporary); }
      let items;
      try {
        items = raw === undefined ? Object.freeze([]) : await decodeLibrary(raw, readFormula);
      } catch {
        return set('memory', state.items, 'Не удалось прочитать библиотеку из профиля. Она осталась без изменений. ' +
          'Новые записи доступны до закрытия окна. Сохраните их в JSON.');
      }
      // Another window may commit while a large snapshot is being checked.
      // Keep the previous state until the user can load the newer snapshot.
      if (raw !== undefined) {
        try {
          if (await transaction() !== raw) return set('stale', state.items, conflict);
        } catch { return set('memory', state.items, temporary); }
      }
      contents = raw;
      return set('local', items, 'Хранится в этом профиле.');
    } finally { busy = false; }
  }

  async function commit(expected, next) {
    if (busy || state !== expected || !['local', 'memory'].includes(state.mode)) throw new Conflict();
    busy = true;
    try {
      const text = await encodeLibrary(next);
      if (state.mode === 'local') {
        try {
          await transaction(contents, text);
          contents = text;
        } catch (error) {
          if (error instanceof Conflict) {
            set('stale', state.items, conflict);
            throw error;
          }
          return set('memory', next, temporary);
        }
      }
      return set(state.mode, next, state.message);
    } finally { busy = false; }
  }
  return {get state() {return state;}, load, commit};
}
