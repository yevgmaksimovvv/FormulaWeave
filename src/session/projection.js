import { serializeFormula } from '../core/index.js';
import { unique } from '../core/model.js';

export const formats = Object.freeze({
  latex:'LaTeX', unicodemath:'UnicodeMath', mathml:'MathML', omml:'OMML', ascii:'ASCII',
});
export function project(draft, viewFormat) {
  if (viewFormat === 'auto' || draft.format === viewFormat || !draft.tree) {
    return {text:draft.source, warnings:[], derived:false};
  }
  const output = serializeFormula(draft.tree,viewFormat);
  return {...output, derived:true};
}

export function exportDraft(draft, format) {
  if (!draft.ready) throw Error(draft.error || 'Сначала введите формулу.');
  const {text, warnings} = serializeFormula(draft.tree,format);
  return {
    text, tree:structuredClone(draft.tree), source:draft.source, format:draft.format,
    warnings:unique(draft.warnings,warnings),
  };
}
