import { checkString, checkTree, diagnostics, limits } from './tree.js';
import { parseLinear } from './linear-input.js';
import { writeLatex } from './latex-output.js';
import { writeKeyboard } from './keyboard-output.js';
import { readXML } from './xml.js';
import { readMathML, writeMathML } from './mathml.js';
import { readOMML } from './omml-input.js';
import { writeOMML } from './omml-output.js';
import { sameOMMLRunStyles } from './omml-styles.js';

const formats = new Set(['latex', 'mathlive', 'ascii', 'unicodemath', 'omml', 'mathml']);

function detectLinear(input) {
  if (/^(?:\$|\\[([])/.test(input) || /\\(?:[a-zA-Z]+)\s*(?:\{|\[)/.test(input)) return 'latex';
  if (/\\(?:matrix|sqrt|pmatrix|eqarray)\s*\(/.test(input) || /[√∛∜■█▒⁡〖〗]/.test(input)) return 'unicodemath';
  if (/\\[a-zA-Z]+/.test(input)) return 'latex';
  return /[^\x00-\x7F]/.test(input) ? 'unicodemath' : 'ascii';
}

function unboxLatex(input) {
  for (const [open, close] of [['$$', '$$'], ['$', '$'], ['\\(', '\\)'], ['\\[', '\\]']]) {
    if (!input.startsWith(open)) continue;
    if (input.length < open.length + close.length || !input.endsWith(close)) {
      throw new Error(`Не найден закрывающий разделитель LaTeX «${close}».`);
    }
    return input.slice(open.length, -close.length).trim();
  }
  return input;
}

function read(source, format, warn) {
  checkString(source);
  const input = source.trim();
  if (!input) throw new Error('Введите формулу.');
  if (format !== 'auto' && !formats.has(format)) throw new Error('Неизвестный входной формат формулы.');
  let tree;
  if (format === 'mathml' || format === 'omml' || format === 'auto' && /^<[?!_\p{L}]/u.test(input)) {
    const element = readXML(input);
    if (format === 'auto') format = ['oMath', 'oMathPara'].includes(element.localName) ? 'omml' : 'mathml';
    tree = format === 'omml' ? readOMML(element, warn) : readMathML(element, warn);
  } else {
    if (format === 'auto') format = detectLinear(input);
    const expression = format === 'latex' || format === 'mathlive' ? unboxLatex(input) : input;
    if (!expression) throw new Error('Между разделителями нет формулы.');
    tree = parseLinear(expression, format, warn);
  }
  checkTree(tree, warn);
  return { tree, format, source };
}

// Сопоставляем с полями заново прочитанного дерева. Порядок свойств JSON и
// дополнительные данные редактора не влияют на проверку формулы.
function sameTree(original, parsed, ignoresColor) {
  if (original === parsed || original == null && parsed == null) return true;
  if (!original || !parsed || typeof original !== 'object' || typeof parsed !== 'object') return false;
  // Линейная запись сообщает о потере цвета отдельно. Продолжаем сравнивать
  // содержимое этого узла и все соседние аргументы, даже если цвет уже опущен.
  if (ignoresColor && original.type === 'style' && original.color) {
    if (!original.variant) return sameTree(original.body, parsed, ignoresColor);
    original = { ...original, color: null };
  }
  if (Array.isArray(parsed)) {
    return Array.isArray(original) && parsed.length === original.length
      && parsed.every((node, i) => sameTree(original[i], node, ignoresColor));
  }
  return Object.keys(parsed).every(key => sameTree(original[key], parsed[key], ignoresColor));
}

function write(tree, format, warn) {
  let output;
  switch (format) {
    case 'latex': case 'mathlive': output = writeLatex(tree, warn, format === 'mathlive'); break;
    case 'unicodemath': output = writeKeyboard(tree, false, warn); break;
    case 'ascii': output = writeKeyboard(tree, true, warn); break;
    case 'mathml': output = writeMathML(tree, warn); break;
    case 'omml': output = writeOMML(tree, warn); break;
    default: throw new Error('Выберите выходной формат формулы.');
  }
  if (output.length > limits.source) {
    warn('Результат длиннее ограничения на повторный ввод. Разделите формулу перед повторным разбором.');
  } else {
    // Учитываем неоднозначную запись, даже если на неё ещё нет специального
    // правила. Повторный разбор не вызывает сериализацию и не меняет исходник.
    try {
      let readWarning = false;
      const parsed = read(output, format, () => { readWarning = true; });
      if (!sameTree(tree, parsed.tree, format === 'ascii' || format === 'unicodemath') &&
          !(format === 'omml' && !readWarning && sameOMMLRunStyles(tree, parsed.tree, output))) {
        warn('При повторном разборе изменилась структура записи. Сверьте результат с исходником.');
      }
    } catch {
      warn('Не удалось повторно разобрать результат. Проверьте запись перед переносом.');
    }
  }
  return output;
}

export function parseFormula(source, format = 'auto') {
  const d = diagnostics();
  const result = read(source, format, d.warn);
  return { ...result, warnings: d.values() };
}

// Данные MathLive в редакторе подписаны как LaTeX. Уточняем только переносы,
// которые иначе потеряют пустую строку, сохраняя исходные команды и обёртки.
export function mathLiveDraftSource(source, tree) {
  checkString(source);
  const ends = [];
  let input;
  try {
    input = unboxLatex(source.trim());
    const parsed = parseLinear(input, 'mathlive', () => {}, ends);
    // У переданного извне дерева может быть собственная текстовая подпись.
    if (!ends.length || !sameTree(tree, parsed)) return source;
  } catch {
    return source;
  }
  const offset = source.indexOf(input);
  const pieces = [];
  let start = 0;
  for (const end of ends) {
    pieces.push(source.slice(start, offset + end), '{}');
    start = offset + end;
  }
  pieces.push(source.slice(start));
  const explicit = pieces.join('');
  checkString(explicit);
  return explicit;
}

export function serializeFormula(tree, format) {
  const d = diagnostics();
  checkTree(tree, d.warn);
  const text = write(tree, format, d.warn);
  return { text, warnings: d.values() };
}

export function convertFormula(source, from, to) {
  const d = diagnostics();
  const result = read(source, from ?? 'auto', d.warn);
  const text = write(result.tree, to, d.warn);
  return { ...result, text, warnings: d.values() };
}
