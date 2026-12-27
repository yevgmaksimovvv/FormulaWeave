/** @import { SourceSnapshot, SourceTrace } from '../contracts/source.js' */
import { snapshot } from '../source/snapshot.js';
import { parseLinear } from './codecs.js';
import { unboxLatex } from './latex-box.js';
import { checkString, checkTree, diagnostics } from './tree.js';

/** @param {string} source @param {SourceTrace} trace */
function readLatex(source, trace) {
  const d = diagnostics();
  try {
    checkString(source);
    const input = source.trim();
    if (!input) throw new Error('Введите формулу.');
    const { expression, offset } = unboxLatex(input);
    const origin = source.length - source.trimStart().length + offset;
    const tree = parseLinear(expression, 'latex', d.warn, undefined, {
      node: (node, start, end) => trace.node(node, origin + start, origin + end),
      exponent: (node, start, end, grouped) => trace.exponent(node, origin + start, origin + end, grouped),
    });
    checkTree(tree, d.warn);
    return { tree, warnings: d.values() };
  } catch (error) {
    d.warn(error instanceof Error ? error.message : 'Не удалось разобрать формулу.');
    return { tree: null, warnings: d.values() };
  }
}

/** @param {string} source @returns {SourceSnapshot} */
export function parseLatexSource(source) {
  if (typeof source !== 'string') throw new TypeError('Для формулы нужна строка.');
  return snapshot(source, readLatex);
}
