/** @import { InputFormat } from '../contracts/formula.js' */
/** @import { FormulaNode, Warn } from '../contracts/tree.js' */
/** @import { Readers, Writers, LinearFormat, OutputFormat, ParsedFormula, SerializedFormula, ConvertedFormula } from '../contracts/conversion.js' */
import { importWarnings } from './result-messages.js';
import { checkString, checkTree, diagnostics, limits } from './tree.js';
import { readXML } from './xml.js';
import {
  parseLinear, readMathML, readOMML, sameOMMLRunStyles,
  writeKeyboard, writeLatex, writeMathML, writeOMML,
} from './codecs.js';
import { isFormat, isInputFormat } from '../contracts/input.js';

/** @type {Readers<ReturnType<typeof readXML>>} */
const readers = {
  latex: (input, warn) => parseLinear(unboxLatex(input), 'latex', warn),
  mathlive: (input, warn) => parseLinear(unboxLatex(input), 'mathlive', warn),
  ascii: (input, warn) => parseLinear(input, 'ascii', warn),
  unicodemath: (input, warn) => parseLinear(input, 'unicodemath', warn),
  mathml: readMathML,
  omml: readOMML,
};

/** @type {Writers} */
const writers = {
  latex: (tree, warn) => writeLatex(tree, warn, false),
  mathlive: (tree, warn) => writeLatex(tree, warn, true),
  ascii: (tree, warn) => writeKeyboard(tree, true, warn),
  unicodemath: (tree, warn) => writeKeyboard(tree, false, warn),
  mathml: writeMathML,
  omml: writeOMML,
};

/** @param {string} input @returns {LinearFormat} */
function detectLinear(input) {
  if (/^(?:\$|\\[([])/.test(input) || /\\(?:[a-zA-Z]+)\s*(?:\{|\[)/.test(input)) return 'latex';
  if (/\\(?:matrix|sqrt|pmatrix|eqarray)\s*\(/.test(input) || /[√∛∜■█▒⁡〖〗]/.test(input)) return 'unicodemath';
  if (/\\[a-zA-Z]+/.test(input)) return 'latex';
  return /[^\x00-\x7F]/.test(input) ? 'unicodemath' : 'ascii';
}

/** @param {string} input */
function unboxLatex(input) {
  for (const [open, close] of [['$$', '$$'], ['$', '$'], ['\\(', '\\)'], ['\\[', '\\]']]) {
    if (!input.startsWith(open)) continue;
    if (input.length < open.length + close.length || !input.endsWith(close)) {
      throw new Error(`Не найден закрывающий разделитель LaTeX «${close}».`);
    }
    const expression = input.slice(open.length, -close.length).trim();
    if (!expression) throw new Error('Между разделителями нет формулы.');
    return expression;
  }
  return input;
}

/**
 * @param {string} source
 * @param {InputFormat} format
 * @param {Warn} warn
 * @returns {Omit<ParsedFormula, 'warnings'>}
 */
function read(source, format, warn) {
  checkString(source);
  const input = source.trim();
  if (!input) throw new Error('Введите формулу.');
  if (!isInputFormat(format)) throw new Error('Неизвестный входной формат формулы.');
  let tree;
  if (format === 'mathml' || format === 'omml' || format === 'auto' && /^<[?!_\p{L}]/u.test(input)) {
    const element = readXML(input);
    if (format === 'auto') format = ['oMath', 'oMathPara'].includes(element.localName ?? '') ? 'omml' : 'mathml';
    tree = readers[format](element, warn);
  } else {
    if (format === 'auto') format = detectLinear(input);
    tree = readers[format](input, warn);
  }
  checkTree(tree, warn);
  return { tree, format, source };
}

// Сопоставляем с полями заново прочитанного дерева. Порядок свойств JSON и
// дополнительные данные редактора не влияют на проверку формулы.
/**
 * @param {unknown} original
 * @param {unknown} parsed
 * @param {boolean} [ignoresColor]
 * @returns {boolean}
 */
function sameTree(original, parsed, ignoresColor = false) {
  if (original === parsed || original == null && parsed == null) return true;
  if (!original || !parsed || typeof original !== 'object' || typeof parsed !== 'object') return false;
  // Линейная запись сообщает о потере цвета отдельно. Продолжаем сравнивать
  // содержимое этого узла и все соседние аргументы, даже если цвет уже опущен.
  let left = /** @type {Record<string, unknown>} */ (original);
  const right = /** @type {Record<string, unknown>} */ (parsed);
  if (ignoresColor && left.type === 'style' && left.color) {
    if (!left.variant) return sameTree(left.body, parsed, ignoresColor);
    left = { ...left, color: null };
  }
  if (Array.isArray(parsed)) {
    return Array.isArray(left) && parsed.length === left.length
      && parsed.every((node, i) => sameTree(left[i], node, ignoresColor));
  }
  return Object.keys(right).every(key => sameTree(left[key], right[key], ignoresColor));
}

/**
 * @param {FormulaNode} tree
 * @param {OutputFormat} format
 * @param {Warn} warn
 */
function write(tree, format, warn) {
  if (format !== 'mathlive' && !isFormat(format)) throw new Error('Выберите выходной формат формулы.');
  const output = writers[format](tree, warn);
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
        warn(importWarnings.structure);
      }
    } catch {
      warn('Не удалось повторно разобрать результат. Проверьте запись перед переносом.');
    }
  }
  return output;
}

/**
 * @param {string} source
 * @param {InputFormat} [format]
 * @returns {ParsedFormula}
 */
export function parseFormula(source, format = 'auto') {
  const d = diagnostics();
  const result = read(source, format, d.warn);
  return { ...result, warnings: d.values() };
}

// Данные MathLive в редакторе подписаны как LaTeX. Уточняем только переносы,
// которые иначе потеряют пустую строку, сохраняя исходные команды и обёртки.
/** @param {string} source @param {FormulaNode} tree */
export function mathLiveDraftSource(source, tree) {
  checkString(source);
  /** @type {number[]} */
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

/**
 * @param {FormulaNode} tree
 * @param {OutputFormat} format
 * @returns {SerializedFormula}
 */
export function serializeFormula(tree, format) {
  const d = diagnostics();
  checkTree(tree, d.warn);
  const text = write(tree, format, d.warn);
  return { text, warnings: d.values() };
}

/**
 * @param {string} source
 * @param {InputFormat | null | undefined} from
 * @param {OutputFormat} to
 * @returns {ConvertedFormula}
 */
export function convertFormula(source, from, to) {
  const d = diagnostics();
  const result = read(source, from ?? 'auto', d.warn);
  const text = write(result.tree, to, d.warn);
  return { ...result, text, warnings: d.values() };
}
