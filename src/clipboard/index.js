import { ClipboardError, DOCS_MIME, plainDocsText, readDocsTree } from './docs.js';
import { docsLatex } from './vocabulary.js';
import { argumentAdvice } from './arguments.js';
import * as localCore from '../core/index.js';

export { DOCS_MIME };

const formats = new Map([
  ['docs', 'latex'], ['word', 'mathml'], ['latex', 'latex'], ['unicodemath', 'unicodemath'],
  ['ascii', 'ascii'], ['mathml', 'mathml'], ['omml', 'omml'],
]);
const docsFailure = 'Не удалось прочитать формулу Google Документов. Вставьте исходник LaTeX.';
const importHint = 'Из Google Документов переносится структура формулы. При необходимости сверьте оформление.';

function checkedText(text) {
  if (typeof text !== 'string' || text.length > 131072 || !text.trim()
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(text)) {
    throw new ClipboardError('Пустая, слишком длинная или недопустимая запись формулы.');
  }
  return text;
}

function read(payload, core) {
  const restored = new Set();
  const tree = readDocsTree(payload, message => restored.add(message));
  if (!tree) return null;
  try {
    const { text, warnings } = core.serializeFormula(tree, 'latex');
    const advisory = argumentAdvice(tree, true)?.advisory;
    return { tree, format: 'latex', source: checkedText(text),
      warnings: [...restored, ...warnings], ...(advisory ? { advisory } : {}),
      hint: advisory ? 'Формулу можно править. Сверьте границы с оригиналом.' : importHint };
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

const delimiters = new Map([['(', ')'], ['[', ']'], ['|', '|'], ['\\{', '\\}']]);

// В обычном фрагменте Office Math пара скобок может лежать двумя
// самостоятельными знаками. Объединяем только внутри одной строки и заново
// проверяем весь результат ядром. Основание индекса за границу не переносим.
function groupParentheses(tree, original, core) {
  if (tree?.type !== 'row' || !original.warnings.length ||
    !tree.children.some(c => c.type === 'symbol' && c.value === '(')) return original;
  const rows = [[]];
  for (const child of tree.children) {
    if (child.type === 'symbol' && child.kind === 'operator' && child.value === '(') {
      if (rows.length >= 20) return original;
      rows.push([]);
    } else if (child.type === 'symbol' && child.kind === 'operator' && child.value === ')') {
      if (rows.length === 1 || !rows.at(-1).length) return original;
      const children = rows.pop();
      const body = children.length === 1 ? children[0] : { type: 'row', children };
      rows.at(-1).push({ type: 'fence', left: '(', right: ')', body });
    } else rows.at(-1).push(child);
  }
  if (rows.length !== 1) return original;
  try {
    const children = rows[0];
    const grouped = core.serializeFormula(children.length === 1 ? children[0] : { type: 'row', children }, 'latex');
    return grouped.warnings.length ? original : grouped;
  } catch { return original; }
}

function docsShorthand(text, core) {
  const shorter = text.replaceAll('^{\\prime}', "'").replace(/\\colon(?![A-Za-z]) ?/g, ':');
  if (shorter === text) return text;
  try {
    const before = core.parseFormula(text, 'latex'), after = core.parseFormula(shorter, 'latex');
    if (!before.warnings.length && !after.warnings.length &&
      JSON.stringify(before.tree) === JSON.stringify(after.tree)) return shorter;
  } catch { /* Сохраняем исходную запись и предупреждение о неизвестной команде. */ }
  return text;
}

function docsWarnings(text, warnings) {
  let unknown = false;
  // Отсутствующие пределы суммы и интеграла передаются без нижнего
  // или верхнего индекса. Пустая группа вместо аргумента небезопасна.
  if (/\{\s*\}/.test(text)) warnings.add('Заполните пустые аргументы формулы перед переносом в Google Документы.');
  const closers = [];
  const commands = /\\([a-zA-Z]+|.)/g;
  for (let match; (match = commands.exec(text));) {
    const name = match[1];
    const start = commands.lastIndex;
    if (name === 'begin' || name === 'end') {
      warnings.add('Матрица может потерять сетку при конвертации DOCX в Google Документы. Для обратной правки выберите LaTeX и вставьте исходник текстом или передайте оригинал DOCX без преобразования.');
    } else if (['mathbf', 'boldsymbol', 'bm'].includes(name)) {
      warnings.add('Google Документы могут потерять жирное начертание символов.');
    } else if (name === 'mathrm' || name === 'textcolor') {
      warnings.add('Google Документы могут изменить начертание или цвет символов.');
    } else if (name === 'binom') {
      warnings.add('При экспорте из Google Документов биномиальный коэффициент может стать обычной дробью. Не полагайтесь на такую копию.');
    } else if (name === 'left' || name === 'right') {
      const mark = text[start] === '\\' ? text.slice(start, start + 2) : text[start];
      if (name === 'left' && delimiters.has(mark)) {
        closers.push({ mark: delimiters.get(mark), start: start + mark.length });
      } else {
        const closer = closers.pop();
        if (name !== 'right' || !mark || !closer || closer.mark !== mark || closer.start === match.index) unknown = true;
      }
      if (mark) commands.lastIndex += mark.length;
    } else if (name === 'text') {
      const end = text.indexOf('}', start);
      const body = text.slice(start + 1, end);
      if (text[start] !== '{' || end < 0 || !plainDocsText(body)) unknown = true;
      else commands.lastIndex = end + 1;
    } else if (name === 'lim') {
      // Наблюдавшийся предел имеет два непустых аргумента по сторонам стрелки.
      if (!text.startsWith('_{', start) || !/^[^}]+\\(?:to|rightarrow)(?![a-zA-Z])[^}]+/.test(text.slice(start + 2))) unknown = true;
    } else if (name !== '\\' && !docsLatex.has(name)) unknown = true;
  }
  if (unknown || closers.length) warnings.add('Поддержка части команд LaTeX в Google Документах не подтверждена. Формула может остаться текстом.');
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
  if (/<mo(?:\s[^>]*)?>∗<\/mo>/.test(text)) warnings.add('Word может сохранить математический знак ∗ как *.');
  return checkedText(tag + text.slice(end));
}

// core — локальное ядро. В буфер может попасть только результат его сериализации.
export function prepareFormulaCopy(tree, target, core) {
  const format = formats.get(target);
  if (!format) throw new ClipboardError('Выберите назначение копирования формулы.');
  let result = core.serializeFormula(tree, format);
  if (target === 'docs') result = groupParentheses(tree, result, core);
  const warnings = new Set(result.warnings);
  let text = checkedText(result.text), hint, advisory;
  if (target === 'docs') {
    if (/[\r\n\u0085\u2028\u2029]/.test(text)) {
      throw new ClipboardError('Для Google Документов нужна однострочная формула. Выберите LaTeX для вставки текстом.');
    }
    text = docsShorthand(text, core);
    docsWarnings(text, warnings);
    text = checkedText('\\(' + text.trim() + '\\)');
    const scope = argumentAdvice(tree);
    advisory = scope?.advisory;
    hint = scope?.hint ?? 'Вставьте через Ctrl+V.';
  } else if (target === 'word') {
    text = inlineMathML(text, warnings);
    hint = 'Для OMML используйте надстройку Word.';
  }
  return Object.freeze({ target, format, text, warnings: Object.freeze([...warnings]),
    ...(hint ? { hint } : {}), ...(advisory ? { advisory } : {}) });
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
