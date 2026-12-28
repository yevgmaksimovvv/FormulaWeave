// A separate channel for the visible Word panel. No clipboard payloads,
// document packages, coordinates or arbitrary XML are sent to the host.
import { isRecord } from '../contracts/input.js';
import { knownToolsReply, validScheme } from './index.js';
import { wordWebView } from '../word/client.js';

const failure = 'Не удалось сверить ответ Word. Обновите список формул.';
const actions = new Map([
  ['tools.scan', []], ['tools.prepare', ['token', 'picks', 'text']], ['tools.apply', ['plan']],
  ['tools.number', ['token']], ['tools.reference', ['token', 'target']],
  ['tools.update', ['token']], ['tools.goto', ['token', 'target']],
]);
let sequence = 0;
const nextId = () => 'formulaweave.tools.' + (++sequence);
const key = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value);
const count = n => Number.isInteger(n) && n >= 0 && n <= 500000;
const label = (value, limit) => typeof value === 'string' && value.length <= limit && !/[\p{Cc}\p{Cs}]/u.test(value);

function validRequest(action, data) {
  let keys = actions.get(action);
  if (!keys || !isRecord(data)) return false;
  if ((action === 'tools.number' || action === 'tools.update') && Object.hasOwn(data, 'scheme')) {
    if (!validScheme(data.scheme)) return false;
    keys = [...keys, 'scheme'];
  }
  const names = Object.keys(data);
  if (action === 'tools.scan' && names.length === 1) return names[0] === 'refresh' && data.refresh === true;
  if (keys.length !== names.length || keys.some(k => !Object.hasOwn(data, k))) return false;
  if (action === 'tools.scan') return true;
  if (action === 'tools.apply') return key(data.plan);
  if (!key(data.token)) return false;
  if (keys.includes('target')) return key(data.target);
  if (action !== 'tools.prepare') return true;
  return Array.isArray(data.picks) && data.picks.length > 0 && data.picks.length <= 128 &&
    data.picks.every(key) && new Set(data.picks).size === data.picks.length &&
    typeof data.text === 'string' && /^[A-Za-z0-9Α-ΡΣ-Ωα-ωА-Яа-яЁё]$/u.test(data.text);
}

function validInventory(data) {
  if (!key(data.token) ||
    ![data.fields, data.pictures, data.embedded].every(count)) return false;
  let volume = 0;
  const ids = new Set();
  for (const [i, row] of data.items.entries()) {
    if (row.id !== 'm' + (i + 1) || row.ordinal !== i + 1 ||
      ![row.paragraph, row.table, row.row, row.column].every(count) ||
      !['main', 'table'].includes(row.place) || !label(row.section, 160) || !/^s[1-9]\d{0,5}$/.test(row.sectionId) ||
      !label(row.readOnly, 1024) || (row.number != null && !/^\d{1,9}([.-]\d{1,9}){0,4}$/.test(row.number)) ||
      typeof row.display !== 'boolean') return false;
    ids.add(row.id);
    if (row.omml === null) {
      if (row.slots.length || !row.readOnly) return false;
      continue;
    }
    if (typeof row.omml !== 'string' || row.omml.length > 131072 || (volume += row.omml.length) > 1048576) return false;
    for (const slot of row.slots) {
      if (!count(slot.offset) || slot.key !== row.id + '.' + slot.offset ||
        !key(slot.role) || slot.symbol !== row.omml[slot.offset] || !label(slot.symbol, 1)) return false;
    }
  }
  const n = data.numbering;
  return [n.addError, n.linkError, n.updateError].every(value => label(value, 1024)) &&
    count(n.stale) && count(n.references) && [null, 'below', 'inline'].includes(n.placement) &&
    (n.selected == null || ids.has(n.selected)) &&
    new Set(n.targets.map(t => t.target)).size === n.targets.length &&
    n.targets.every(t => ids.has(t.target) && [t.number, t.expected].every(v =>
      typeof v === 'string' && /^\d{1,6}(?:[.-]\d{1,3})?$/.test(v)));
}

export function createToolsTransport({ webview, active, onInvalidate, timeout = 60000, win = window }) {
  let pending = null;
  let disposed = false;
  const bound = () => !disposed && wordWebView(win) === webview;
  function clear() {
    const current = pending;
    if (current) clearTimeout(current.timer);
    pending = null;
    return current;
  }
  function stop() {
    clear()?.reject(new Error(failure));
  }
  function receive({ data }) {
    if (!bound() || !data || typeof data !== 'object') return;
    const moved = data.action === 'address.changed' && Object.keys(data).length === 1;
    if (moved || (data.action === 'tools.invalidated' && data.id == null)) {
      stop();
      onInvalidate(moved);
      return;
    }
    if (!pending || data.id !== pending.id) return;
    const cmd = clear();
    try {
      if (!active() || !knownToolsReply(cmd.action, data)) throw Error();
      if (data.ok === false && label(data.error, 1024) && data.error) {
        cmd.resolve({ ok: false, error: data.error });
        return;
      }
      if (data.ok !== true || (cmd.action === 'tools.scan' && !validInventory(data))) throw Error();
      if (cmd.action === 'tools.prepare' && (!key(data.plan) || !data.changes.length)) throw Error();
      cmd.resolve(data);
    } catch { cmd.reject(new Error(failure)); }
  }
  function request(action, payload) {
    return new Promise((resolve, reject) => {
      if (!bound() || !active() || pending || !validRequest(action, payload)) return reject(new Error(failure));
      const id = nextId();
      const timer = setTimeout(() => {
        if (pending?.id === id) clear().reject(new Error('Word не ответил вовремя. Обновите список формул.'));
      }, timeout);
      pending = { id, action, timer, reject, resolve };
      try { webview.postMessage({ id, action, ...payload }); }
      catch { if (pending?.id === id) stop(); }
    });
  }
  function reset() {
    stop();
    if (bound()) {
      try { webview.postMessage({ id: nextId(), action: 'tools.reset' }); }
      catch { /* The page may be closing. Never retry a write. */ }
    }
  }
  function dispose() {
    if (disposed) return;
    reset();
    disposed = true;
    webview.removeEventListener('message', receive);
  }
  webview.addEventListener('message', receive);
  return Object.freeze({ request, reset, dispose });
}
