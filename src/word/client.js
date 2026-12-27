import { checkWordInsert, inspectWordSelection, ommlTooLong, wordMatch } from './verify.js';
import { wordReadback } from '../core/result.js';
import { limits } from '../core/tree.js';
import { parseFormula } from '../core/index.js';
import { isRecord } from '../contracts/input.js';

const entry = 'https://formulaweave.invalid/index.html';
const unavailable = 'Связь с Word доступна только в установленной надстройке.';
const refresh = 'Заново получите выделение из Word.';
const unknown = 'Не удалось подтвердить вставку. Сначала проверьте документ и историю отмены Word. ' +
  'Нажмите Ctrl+Z в Word, только если верхняя команда в списке — эта правка FormulaWeave.';
const controlCodes = /[\u0000-\u001F\u007F-\u009F\uD800-\uDFFF]/u;
let nextId = 0;

// В действующем протоколе WordSession и WordRecord передают текст без
// кода ошибки. До перехода на коды принимаем только известные сообщения.
const errors = new Set([
  'Документ или выделение изменилось.',
  'Документ или выделение изменилось. ' + refresh,
  'Некорректная команда редактора.',
  'Активируйте редактор и нажмите «Получить из Word» для текущего документа.',
  'Команда не поддерживается надстройкой Word.',
  'Выберите одно уравнение, короткий текст или точку вставки в основном тексте.',
  'Подтвердите замену выделенного текста формулой.',
  'Не удалось выполнить команду. Проверьте выделение в Word.',
  'Повреждённая или неподдерживаемая структура формулы Office Math.',
  'Не удалось прочитать XML формулы. Проверьте разметку.',
  'Не удалось надёжно сверить структуру уравнения Word. Вставка отменена.',
  'Word уже записывает другое действие. Дождитесь его завершения.',
  'Word не подтвердил запись. При сверке исходного содержимого изменений не обнаружено.',
  'Word не подтвердил результат. Часть изменений могла сохраниться. Проверьте документ и историю отмены Word. ' +
    'Нажмите Ctrl+Z в Word, только если верхняя команда в списке — эта правка FormulaWeave.',
]);
const reasons = new Set([
  'Word уже записывает другое действие. Повторите после его завершения.',
  'Откройте редактируемый документ в Word.',
  'Документ защищён или доступен только для чтения. Выберите редактируемый документ.',
  'В документе включена запись исправлений. Вставка через надстройку недоступна.',
  'Выберите уравнение, текст или точку вставки в основном тексте Word.',
  'Выделено несколько уравнений. Выберите только одно.',
  'Курсор стоит на границе формулы. Выделите её целиком или переместите курсор и обновите выделение.',
  'Курсор стоит на границе формулы.',
  'Граница уравнения.',
  'Выделите только одно уравнение целиком или поставьте курсор внутри него.',
  'Слишком большое уравнение для редактора.',
  'Выделите не более 8192 символов в одном абзаце.',
  'В выбранной области есть поля, ссылки или служебные элементы Word. Выберите другой фрагмент.',
]);

// The portable editor must never start exchanging messages with another
// application just because it also happens to be hosted in a WebView.
export function wordWebView(win = globalThis.window) {
  if (!win || win.top !== win || win.location?.href !== entry) return null;
  const host = win.chrome?.webview;
  return host && ['addEventListener', 'removeEventListener', 'postMessage']
    .every(key => typeof host[key] === 'function') ? host : null;
}

function safeString(value, limit) {
  return typeof value === 'string' && value.length > 0 && value.length <= limit && !controlCodes.test(value);
}

export function inspectEquation(omml) {
  const { tree, warnings } = parseFormula(omml, 'omml');
  if (tree.type === 'row' && !tree.children.length) {
    throw new Error('В уравнении нет распознанных элементов.');
  }
  return warnings;
}

// Действующая надстройка не передаёт версию. Версия 1 сообщения
// с исходником не устанавливает совместимость с командами Word.
function decode(message, writing) {
  const { kind, token, omml, text, reason, error } = message;
  const invalid = () => { throw new Error(writing ? unknown : 'Word вернул некорректное выделение. ' + refresh); };
  if (!isRecord(message) || 'version' in message) invalid();
  if (message.ok === false && errors.has(error)) throw new Error(error);
  const fields = ['id', 'ok', 'token', 'kind'];
  if (kind === 'equation') fields.push('omml');
  if (kind === 'text') fields.push('text');
  if (kind === 'unsupported') fields.push('reason');
  if (writing) fields.push('outcome'); // Игнорируем. Подтверждение строим только после сверки.
  if (Object.keys(message).some(key => !fields.includes(key))) invalid();
  if (message.ok !== true || !safeString(token, 128) || (writing && kind !== 'equation')) invalid();
  switch (kind) {
    case 'equation':
      if (typeof omml !== 'string' || !omml.trim()) invalid();
      if (omml.length > limits.source) {
        throw new Error((writing ? unknown : 'Word вернул некорректное выделение.') + ' ' + ommlTooLong);
      }
      if (!writing) {
        try { return { kind, omml, warnings: inspectWordSelection(omml) }; } catch { invalid(); }
      }
      return { kind, omml };
    case 'text':
      if (!safeString(text, 8192)) invalid();
      return { kind, text };
    case 'caret':
      return { kind };
    case 'unsupported':
      return { kind, reason: reasons.has(reason) ? reason :
        'Выберите одно уравнение, короткий текст или точку вставки в основном тексте Word.' };
    default:
      return invalid();
  }
}

// A selection token stays inside this closure. The editor sees a local revision
// and must provide it on insert so a stale click cannot use a later selection.
export function createWordClient({ webview = wordWebView(), timeoutMs = 15000, onState = () => {} } = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120000) {
    throw new Error('Время ожидания Word должно быть от 1 до 120000 мс.');
  }
  let revision = 0;
  let token = null;
  let pending = null;
  let state = Object.freeze({ status: webview ? 'idle' : 'unavailable', kind: null, revision,
    message: webview ? '' : unavailable });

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
    revision++;
    token = null;
    if (pending) fail(new Error(pending.writing ? unknown : refresh));
    else publish('idle', null, refresh);
  }

  function receive({ data }) {
    if (data?.action === 'tools.invalidated' && data.id == null) return invalidate();
    if (!pending || !data || data.id !== pending.id) return;
    let result;
    try {
      result = decode(data, pending.writing);
      if (pending.writing) {
        const match = wordMatch(pending.omml, result.omml);
        if (!match) throw new Error(unknown);
        // Только ответ на текущую запись после сверки OMML. Повторную
        // правку после сохранения и открытия этот запрос не проверяет.
        result.outcome = wordReadback(match);
        if (match === 'asterisk') result.normalizedAsterisk = true;
      }
    } catch (error) {
      fail(error);
      return;
    }
    const current = pending;
    pending = null;
    clearTimeout(current.timer);
    token = result.kind === 'unsupported' ? null : data.token;
    revision++;
    current.resolve(Object.freeze({ ...result, revision }));
    const status = token ? result.warnings?.length ? 'review' : 'ready' : 'unsupported';
    publish(status, result.kind, result.reason);
  }

  function checkIdle() {
    if (!webview || state.status === 'closed') throw new Error(unavailable);
    if (pending) throw new Error('Дождитесь ответа Word.');
  }

  function request(payload) {
    const id = 'formulaweave.word.' + (++nextId);
    const writing = payload.action === 'insert';
    token = null;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending?.id === id) fail(new Error(writing ? unknown + ' ' + refresh : 'Word не ответил вовремя. ' + refresh));
      }, timeoutMs);
      pending = { id, writing, omml: payload.omml, resolve, reject, timer };
      if (!publish(writing ? 'inserting' : 'reading', null)) {
        if (pending?.id === id) fail(new Error('Не удалось показать состояние Word. Команда не отправлена.'));
        return;
      }
      if (pending?.id !== id) return;
      try {
        webview.postMessage({ id, ...payload });
      } catch {
        if (pending?.id === id) fail(new Error(writing ? unknown : 'Не удалось связаться с Word. ' + refresh));
      }
    });
  }

  async function selection(options = {}) {
    checkIdle();
    if (!isRecord(options) || Object.keys(options).some(key => key !== 'explicit')) throw Error(refresh);
    const { explicit = false } = options;
    return request({ action: 'selection', ...(explicit === true ? { refresh: true } : {}) });
  }

  async function insert(options = {}) {
    checkIdle();
    if (!isRecord(options) || Object.keys(options).some(key => !['revision', 'omml', 'replaceText', 'confirmWarnings'].includes(key))) {
      throw Error(refresh);
    }
    const { revision: target, omml, replaceText = false } = options;
    if (!token || target !== revision || !['ready', 'review'].includes(state.status)) throw new Error(refresh);
    if (state.status === 'review' && options.confirmWarnings !== true) {
      throw new Error('Проверьте предупреждения и подтвердите замену формулы.');
    }
    if (typeof omml !== 'string' || !omml.trim()) {
      throw new Error('Для вставки нужна непустая формула OMML.');
    }
    if (state.kind === 'text' && replaceText !== true) throw new Error('Подтвердите замену выделенного текста.');
    checkWordInsert(omml);
    return request({ action: 'insert', token, omml, ...(state.kind === 'text' ? { replaceText: true } : {}) });
  }

  function dispose() {
    if (state.status === 'closed') return;
    webview?.removeEventListener('message', receive);
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(pending.writing ? unknown : 'Подключение к Word закрыто.'));
      pending = null;
    }
    token = null;
    publish('closed', null);
  }

  webview?.addEventListener('message', receive);
  return Object.freeze({ selection, insert, invalidate, dispose, get state() { return state; } });
}
