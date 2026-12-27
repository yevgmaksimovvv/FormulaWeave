/** @import { FormulaNode } from '../contracts/tree.js' */
/** @import { InputFormat } from '../contracts/formula.js' */
import { isInputFormat } from '../contracts/input.js';
import { argumentAdvice } from './arguments.js';
import { parseFormula } from './index.js';
import { inspectTree } from './inspection.js';
import { checkString, checkTree } from './tree.js';

/** @param {...(string | string[] | false | undefined | null)} groups */
export function unique(...groups) {
  /** @type {Set<string>} */
  const values = new Set();
  for (const item of groups.flat()) if (item) values.add(item);
  return [...values];
}

const dangerousTex = /\\(?:href|url|html\w*|css\w*|class|style|id|include\w*|input|openin|openout|read|write|special|require|usepackage|documentclass|(?:re)?new\w*|provide\w*|(?:e|g|x)?def|let|futurelet|csname|expandafter|catcode|directlua|loop|verb|unicode|tooltip|bbox|enclose)(?![a-zA-Z])/i;
const unsafeMarkup = /<\s*\/?\s*(?:[\w.-]+:)?(?:script|img|mglyph|image|svg|html|iframe|object|embed|style|link|video|audio|canvas)\b/i;

/** @param {string} source */
export const unsafeTex = source => dangerousTex.test(source);

/** @param {string} text */
export const countSlots = text => (text.match(/\\placeholder(?:\[[^\]]*\])?\s*\{/g) || []).length;

// У прежнего обработчика текст может быть подписью. В этом случае проверяем
// само дерево и работаем с копией. Без дерева разбираем только исходную строку.
/**
 * @param {string} source
 * @param {InputFormat} [format]
 * @param {FormulaNode} [provided]
 */
export function readInput(source, format = 'auto', provided) {
  checkString(source);
  if (!isInputFormat(format)) throw Error('Выберите формат ввода.');
  if (provided !== undefined) {
    if (!provided) throw Error('Проверьте дерево формулы.');
    /** @type {string[]} */
    const warnings = [];
    checkTree(provided, message => warnings.push(message));
    return { source, format, tree: structuredClone(provided), warnings, slots: 0, supplied: true };
  }
  if (!source.trim()) return null;
  if (unsafeMarkup.test(source) || unsafeTex(source)) {
    throw Error('Вставьте математическую запись без ссылок, изображений и исполняемых команд.');
  }
  const parsed = parseFormula(source, format);
  const slots = ['latex', 'mathlive'].includes(parsed.format) ? countSlots(source) : 0;
  return { ...parsed, slots, supplied: false };
}

/**
 * @param {NonNullable<ReturnType<typeof readInput>>} input
 * @param {ReturnType<typeof inspectTree>} [inspection]
 * @param {string[]} [inherited]
 * @param {string[]} [extra]
 */
export function reviewInput(input, inspection = inspectTree(input.tree, input.supplied), inherited = [], extra = []) {
  const { tree, slots, supplied } = input;
  const detached = supplied && argumentAdvice(tree, true)?.advisory;
  const provenance = unique(inherited, input.warnings, extra,
    inspection.separateBody && (detached || 'Аргумент записан отдельно от оператора. Проверьте границы выражения после переноса.'));
  const warnings = unique(provenance, inspection.emptyCell && !slots && 'В матрице есть пустые ячейки.');
  const incomplete = inspection.missing.length > slots;
  return {
    ready: !incomplete && !slots, incomplete,
    error: incomplete ? unique(inspection.missing).join(' ') : slots ? 'Заполните пустые поля формулы.' : '',
    slots: Math.max(slots, inspection.missing.length), matrices: inspection.matrices, kinds: inspection.kinds,
    advisory: unique(inspection.advisory, !inspection.separateBody && detached).join('\n'),
    detachedAdvice: !!detached, provenance, warnings,
  };
}
