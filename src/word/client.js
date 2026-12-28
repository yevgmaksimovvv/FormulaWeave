import { createDocumentAdapter } from '../hosts/adapter.js';
import { checkWordInsert, inspectWordSelection, ommlTooLong, wordMatch } from './verify.js';
import { wordReadback } from '../core/result.js';
import { limits } from '../core/tree.js';
import { parseFormula } from '../core/index.js';

const entry = 'https://formulaweave.invalid/index.html';
const unavailable = 'Связь с Word доступна только в установленной надстройке.';
const refresh = 'Заново получите выделение из Word.';
const unknown = 'Не удалось подтвердить вставку. Сначала проверьте документ и историю отмены Word. ' +
  'Нажмите Ctrl+Z в Word, только если верхняя команда в списке — эта правка FormulaWeave.';
const controlCodes = /[\u0000-\u001F\u007F-\u009F\uD800-\uDFFF]/u;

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

function decode(message, writing) {
  const { kind, token, omml, text, reason, error } = message;
  const invalid = () => { throw new Error(writing ? unknown : 'Word вернул некорректное выделение. ' + refresh); };
  if (message.ok === false && errors.has(error)) throw new Error(error);
  const fields = ['ok', 'token', 'kind'];
  if (kind === 'equation') {
    fields.push('omml', 'equationId');
    if ('equationId' in message && (typeof message.equationId !== 'string' ||
        !/^[a-f0-9]{32}$/.test(message.equationId))) invalid();
  }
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

function encodeWrite(options, state) {
  if (Object.keys(options).some(key => !['revision', 'omml', 'replaceText', 'confirmWarnings'].includes(key))) {
    throw Error(refresh);
  }
  const { omml, replaceText = false } = options;
  if (state.status === 'review' && options.confirmWarnings !== true) {
    throw Error('Проверьте предупреждения и подтвердите замену формулы.');
  }
  if (typeof omml !== 'string' || !omml.trim()) throw Error('Для вставки нужна непустая формула OMML.');
  if (state.kind === 'text' && replaceText !== true) throw Error('Подтвердите замену выделенного текста.');
  checkWordInsert(omml);
  return { omml, ...(state.kind === 'text' ? { replaceText: true } : {}) };
}

function readWord(body, write, action) {
  const {boundary, ...payload} = body;
  const moving = ['previous','next','return'].includes(action);
  if ('boundary' in body && (!moving || action === 'return' || boundary !== true)) throw Error(refresh);
  const result = decode(payload, !!write);
  if (moving && (result.kind !== 'equation' || !body.equationId)) throw Error(refresh);
  if (boundary) result.boundary = true;
  if (body.equationId) result.equationId = body.equationId;
  if (write) {
    const match = wordMatch(write.omml, result.omml);
    if (!match) throw Error(unknown);
    result.outcome = wordReadback(match);
    if (match === 'asterisk') result.normalizedAsterisk = true;
  }
  return result;
}

// Сохраняем прежние вызовы редактора. Вид команды определяет только
// подтверждённая цель. Автоматического перехода на старый мост нет.
export function createWordClient({ webview = wordWebView(), timeoutMs, onState } = {}) {
  const adapter = createDocumentAdapter({
    host: 'word', channel: webview, timeoutMs, onState, encodeWrite, decode: readWord,
    invalidated: data => data?.action === 'address.changed' && Object.keys(data).length === 1 ? 'address' :
      data?.action === 'tools.invalidated' && data.id == null,
    messages: {
      refresh, unavailable, unknown, invalid: 'Word вернул некорректное выделение. ' + refresh,
      busy: 'Дождитесь ответа Word.', closed: 'Подключение к Word закрыто.',
      offline: 'Не удалось связаться с Word. ' + refresh, timeout: 'Word не ответил вовремя. ' + refresh,
      render: 'Не удалось показать состояние Word. Команда не отправлена.',
    },
  });
  return Object.freeze({
    get capabilities() { return adapter.capabilities; },
    execute: adapter.execute,
    navigate: adapter.navigate,
    selection: options => adapter.execute('read', options),
    insert: options => adapter.execute(adapter.state.kind === 'caret' ? 'insert' : 'replace', options),
    invalidate: adapter.invalidate, dispose: adapter.dispose,
    get state() { return adapter.state; },
  });
}
