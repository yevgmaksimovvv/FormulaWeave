import {decodeLibrary, encodeLibrary} from './catalog.js';
import {Conflict, InvalidRecord} from '../storage/database.js';
import {templateStorage} from '../storage/templates.js';
export {Conflict} from '../storage/database.js';

const temporary = 'Изменения останутся только в этом окне до закрытия. Сохраните копию JSON.';
const damaged = 'Не удалось прочитать библиотеку из профиля. Она осталась без изменений. ' + temporary;

function unavailable(error) {
  if (error instanceof InvalidRecord) return damaged;
  if (error?.name === 'VersionError') return 'Эта версия хранилища профиля не поддерживается. ' + temporary;
  if (error?.name === 'QuotaExceededError') return 'В профиле недостаточно места. ' + temporary;
  return 'Хранилище недоступно. ' + temporary;
}

// Preserve the transaction callback used by existing adapters.
export function createStore(readFormula, transaction) {
  const storage = transaction ? {
    read:() => transaction(),
    async confirm(raw) { if (await transaction() !== raw) throw new Conflict(); },
    write:transaction,
  } : templateStorage();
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
      try { raw = await storage.read(); }
      catch (error) { return set('memory', state.items, unavailable(error)); }
      let items;
      try {
        items = raw === undefined ? Object.freeze([]) : await decodeLibrary(raw, readFormula);
      } catch {
        return set('memory', state.items, damaged);
      }
      // Another window may commit while a large snapshot is being checked.
      // Keep the previous state until the user can load the newer snapshot.
      try { await storage.confirm(raw); }
      catch (error) {
        if (error instanceof Conflict) return set('stale', state.items, error.message);
        return set('memory', items, unavailable(error));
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
          await storage.write(contents, text);
          contents = text;
        } catch (error) {
          if (error instanceof Conflict) {
            set('stale', state.items, error.message);
            throw error;
          }
          return set('memory', next, unavailable(error));
        }
      }
      return set(state.mode, next, state.message);
    } finally { busy = false; }
  }
  return {get state() {return state;}, load, commit};
}
