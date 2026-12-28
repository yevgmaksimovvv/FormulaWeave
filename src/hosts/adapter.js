import { capabilities, protocolVersion, readReply } from '../contracts/document.js';
import { isRecord } from '../contracts/input.js';
import { localAdapter } from './local.js';

let nextId = 0;
let nextRevision = 0;

// Только подпись. Для команд по-прежнему используется полный проверенный адрес.
function wordMark({ windowId, documentId }) {
  const pattern = /^[a-f0-9]{32}\.([A-F0-9]{10})$/;
  const mark = pattern.exec(windowId)?.[1];
  if (mark && pattern.exec(documentId)?.[1] === mark) return mark;
  // Прежние клиенты v1 передают непрозрачную пару без метки.
  let value = 2166136261;
  for (const c of windowId + '/' + documentId) value = Math.imul(value ^ c.charCodeAt(0), 16777619);
  return (value >>> 0).toString(16).padStart(8, '0').toUpperCase();
}

// Состояние одного подключения. Только здесь хранятся адрес и одноразовый
// токен. Редактор передаёт номер ревизии, общий счётчик разделяет клиентов.
export function createDocumentAdapter({ host, channel, timeoutMs = 15000, onState = () => {},
  messages, encodeWrite, decode, invalidated }) {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120000) {
    throw Error('Время ожидания ответа должно быть от 1 до 120000 мс.');
  }
  if (!channel || !Object.hasOwn(capabilities, host) || host === 'local') return localAdapter(messages?.unavailable);
  const supported = capabilities[host];
  let revision = 0;
  let address = null;
  let token = null;
  let pending = null;
  let state = Object.freeze({ status: 'idle', kind: null, revision, message: '' });

  function publish(status, kind, message = '') {
    state = Object.freeze({ status, kind, revision, message });
    try { onState(state); return true; }
    catch { return false; }
  }

  function fail(error) {
    const current = pending;
    if (!current) return;
    pending = null;
    clearTimeout(current.timer);
    token = null;
    current.reject(error);
    publish('error', null, error.message);
  }

  function invalidate() {
    if (state.status === 'closed') return;
    revision = ++nextRevision;
    token = null;
    if (pending) fail(Error(pending.write ? messages.unknown : messages.refresh));
    else publish('idle', null, messages.refresh);
  }

  function receive({ data }) {
    const reason = invalidated?.(data);
    if (reason === 'address') address = null;
    if (reason) return invalidate();
    const current = pending;
    if (!current || !current.sent || data?.id !== current.id) return;
    const reply = readReply(data, current);
    if (!reply) return fail(Error(current.write ? messages.unknown : messages.invalid));
    let result;
    try {
      result = decode(reply.body, current.write, current.action);
    } catch (error) {
      fail(error);
      return;
    }
    pending = null;
    clearTimeout(current.timer);
    address = reply.address;
    token = result.kind === 'unsupported' ? null : reply.body.token;
    revision = ++nextRevision;
    current.resolve(Object.freeze({ ...result, revision, ...(host === 'word' ? { bindingMark: wordMark(address) } : {}) }));
    const status = token ? result.warnings?.length ? 'review' : 'ready' : 'unsupported';
    publish(status, result.kind, result.reason);
  }

  async function execute(command, options = {}, move = null) {
    if (state.status === 'closed') throw Error(messages.unavailable);
    if (pending) throw Error(messages.busy);
    if (typeof command !== 'string' || !Object.hasOwn(supported, command) || !supported[command]) {
      throw Error('Эта команда документа недоступна.');
    }
    if (!isRecord(options)) throw Error(messages.refresh);
    const writing = command !== 'read';
    const action = move ?? (writing ? command : 'selection');
    let fields = {};
    if (move !== null) {
      if (host !== 'word' || writing || !['next','previous','return'].includes(move) ||
          options.revision !== revision || !address || !token || state.kind !== 'equation') throw Error(messages.refresh);
    } else if (writing) {
      if (!token || !address || options.revision !== revision ||
          command !== (state.kind === 'caret' ? 'insert' : 'replace')) throw Error(messages.refresh);
      fields = encodeWrite(options, state);
    } else {
      if (Object.keys(options).some(key => key !== 'explicit') ||
          ('explicit' in options && typeof options.explicit !== 'boolean')) throw Error(messages.refresh);
      if (options.explicit) fields.refresh = true;
    }
    const id = 'formulaweave.' + host + '.' + (++nextId);
    const bound = fields.refresh ? null : address;
    const previous = writing || move !== null ? token : null;
    token = null;
    const payload = { version: protocolVersion, id, action, ...bound, ...fields };
    if (previous) payload.token = previous;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending?.id === id) fail(Error(writing ? messages.unknown + ' ' + messages.refresh : messages.timeout));
      }, timeoutMs);
      pending = { id, action, address: bound, token: previous, write: writing ? fields : null, resolve, reject, timer, sent: false };
      if (!publish(writing ? 'inserting' : 'reading', null)) {
        if (pending?.id === id) fail(Error(messages.render));
        return;
      }
      if (pending?.id !== id) return;
      pending.sent = true;
      try { channel.postMessage(payload); }
      catch {
        if (pending?.id === id) fail(Error(writing ? messages.unknown : messages.offline));
      }
    });
  }

  function dispose() {
    if (state.status === 'closed') return;
    channel.removeEventListener('message', receive);
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(Error(pending.write ? messages.unknown : messages.closed));
      pending = null;
    }
    token = address = null;
    publish('closed', null);
  }

  channel.addEventListener('message', receive);
  return Object.freeze({
    execute:(command, options) => execute(command, options), invalidate, dispose,
    ...(host === 'word' ? {navigate:(action, revision) => execute('read', {revision}, action)} : {}),
    get capabilities() { return state.status === 'closed' ? capabilities.local : supported; },
    get state() { return state; },
  });
}
