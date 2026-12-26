import { ClipboardError, DOCS_MIME, readDocsTree } from './docs.js';
import * as localCore from '../core/index.js';

export { DOCS_MIME };

const formats = new Map([
  ['docs', 'latex'], ['word', 'mathml'], ['latex', 'latex'], ['unicodemath', 'unicodemath'],
  ['ascii', 'ascii'], ['mathml', 'mathml'], ['omml', 'omml'],
]);
const knownLatex = new Set(['frac', 'sqrt', 'alpha', 'beta', 'gamma', 'theta', 'leq', 'sum', 'int', 'sin', 'log']);
const docsFailure = 'Не удалось прочитать формулу Google Документов. Откройте копию DOCX.';
const importHint = 'Из Google Документов переносится структура формулы. При необходимости сверьте оформление.';

function checkedText(text) {
  if (typeof text !== 'string' || text.length > 131072 || !text.trim()
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(text)) {
    throw new ClipboardError('Пустая, слишком длинная или недопустимая запись формулы.');
  }
  return text;
}

function read(payload, core) {
  const tree = readDocsTree(payload);
  if (!tree) return null;
  try {
    const { text, warnings } = core.serializeFormula(tree, 'latex');
    return { tree, format: 'latex', source: checkedText(text), warnings, hint: importHint };
  } catch {
    throw new ClipboardError(docsFailure);
  }
}

// Вызывается для заранее выделенной записи из контейнера браузера.
export function readDocsEquation(payload, core) {
  const formula = read(payload, core);
  if (!formula) throw new ClipboardError('В буфере нет целой формулы Google Документов.');
  return formula;
}

// Читаем только специальный тип, даже если доступен HTML или плоский текст.
export function readClipboardData(data, core) {
  try {
    if (!data?.types?.includes(DOCS_MIME)) return null;
    const formula = read(data.getData(DOCS_MIME), core);
    if (formula && data.types.includes('Files')) {
      throw new ClipboardError('В буфере есть и файл, и формула. Скопируйте только одну формулу.');
    }
    return formula;
  } catch (error) {
    if (error instanceof ClipboardError) throw error;
    throw new ClipboardError(docsFailure);
  }
}

// Только анализ события. Решение об отмене штатной вставки остаётся у поля.
export function readFormulaPaste(event, core) {
  if (event?.type !== 'paste' || event.defaultPrevented) return { kind: 'pass' };
  try {
    const formula = readClipboardData(event.clipboardData, core);
    if (!formula) return { kind: 'pass' };
    return { kind: 'formula', origin: 'docs', ...formula };
  } catch (error) {
    return { kind: 'blocked', error: error instanceof ClipboardError ? error.message : docsFailure };
  }
}

function docsWarnings(text, warnings) {
  let unknown = false;
  for (const match of text.matchAll(/\\([a-zA-Z]+|.)/g)) {
    const name = match[1];
    if (name === 'begin' || name === 'end') {
      warnings.add('Матрица или многострочное выражение в Google Документах может остаться обычным текстом. Используйте DOCX.');
    } else if (['mathbf', 'boldsymbol', 'bm'].includes(name)) {
      warnings.add('Google Документы могут потерять жирное начертание символов.');
    } else if (name !== '\\' && !knownLatex.has(name)) unknown = true;
  }
  if (unknown) warnings.add('Поддержка части команд LaTeX в Google Документах не подтверждена. Формула может остаться текстом.');
}

// Сериализатор ядра выдаёт только один корневой math. Блочное отображение
// при вставке в Word может перенести соседний текст на другую строку.
function inlineMathML(text, warnings) {
  const end = text.indexOf('>');
  if (end < 5 || !/^<math(?:\s|>)/.test(text)) throw new ClipboardError('Для Word требуется MathML.');
  const start = text.slice(0, end);
  const display = /\sdisplay="(?:inline|block)"/;
  const tag = display.test(start) ? start.replace(display, ' display="inline"') : start + ' display="inline"';
  if (/<m(?:over|under)\b[^>]*\baccent(?:under)?="true"/.test(text)) {
    warnings.add('Word может изменить вид надстрочного или подстрочного знака.');
  }
  if (/\bmathvariant="[^"]*bold/.test(text)) warnings.add('Word может заменить жирное начертание на жирный курсив.');
  return checkedText(tag + text.slice(end));
}

// core — локальное ядро. В буфер может попасть только результат его сериализации.
export function prepareFormulaCopy(tree, target, core) {
  const format = formats.get(target);
  if (!format) throw new ClipboardError('Выберите назначение копирования формулы.');
  const result = core.serializeFormula(tree, format);
  const warnings = new Set(result.warnings);
  let text = checkedText(result.text), hint;
  if (target === 'docs') {
    if (/[\r\n\u0085\u2028\u2029]/.test(text)) {
      throw new ClipboardError('Для Google Документов нужна однострочная формула. Используйте DOCX.');
    }
    docsWarnings(text, warnings);
    text = checkedText('\\(' + text.trim() + '\\)');
    hint = 'Вставьте сочетанием Ctrl+V и проверьте, можно ли править формулу в Google Документах.';
  } else if (target === 'word') {
    text = inlineMathML(text, warnings);
    hint = 'Для прямой вставки OMML используйте надстройку Word.';
  }
  return Object.freeze({ target, format, text, warnings: Object.freeze([...warnings]), ...(hint ? { hint } : {}) });
}

export function installClipboard(editor) {
  editor.setPasteReader(data => readClipboardData(data, localCore));
  editor.setCopyProvider((tree, target) => prepareFormulaCopy(tree, target, localCore));
}

// Подключается только к явной команде копирования формулы целиком. Не меняем
// данные, если другой обработчик уже подготовил своё представление.
export function copyFormula(event, prepared) {
  if (event?.type !== 'copy' || event.defaultPrevented || !event.cancelable) return false;
  try {
    const data = event.clipboardData;
    if (!data || data.types.length || !formats.has(prepared.target)) return false;
    data.setData('text/plain', checkedText(prepared.text));
    event.preventDefault();
    return true;
  } catch {
    return false;
  }
}
