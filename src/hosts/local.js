import { offline } from '../contracts/document.js';

// Без редактора документа формула остаётся в локальном сеансе.
// Ни глобального поиска канала, ни подписок, ни отправки данных.
export function localAdapter(message = 'Редактор работает без подключения к документу.') {
  const state = Object.freeze({ status: 'unavailable', kind: null, revision: 0, message });
  return Object.freeze({
    capabilities: offline, state,
    async execute() { throw Error(message); },
    invalidate() {}, dispose() {},
  });
}
