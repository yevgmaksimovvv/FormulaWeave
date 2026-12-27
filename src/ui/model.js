import { isFormat, readWarnings, recordVersion } from '../contracts/input.js';
import { serializeFormula } from '../core/index.js';
import { checkString } from '../core/tree.js';
import { argumentAdvice } from '../core/arguments.js';
import { readInput, reviewInput, unique } from '../core/model.js';
import { copyOutcome } from '../core/result.js';
import { copyHints, docsWarnings, wordWarnings } from '../core/result-messages.js';

// Совместимый вход для редактора и сеанса.
export { inspectTree } from '../core/inspection.js';
export { maxVisualMatrixCells } from '../core/preview.js';
export { editableText, emptyDraft, failedDraft, makeDraft, matchesVisualMatrices, matrixCursorShift } from './field-preview.js';
export { unique };

export const formats = Object.freeze({
  latex:'LaTeX', unicodemath:'UnicodeMath', mathml:'MathML', omml:'OMML', ascii:'ASCII',
});
export const targets = Object.freeze({ word:'Word', docs:'Google Docs', ...formats });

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

// Word treats block MathML as a separate paragraph. Change only the root
// attribute in generated XML. The ordinary MathML target remains unchanged.
function copyText(text,target) {
  if(target==='word') return text.replace(/^<math([^<>]*) display="block">/,'<math$1 display="inline">');
  return text;
}

// Один путь для любого обработчика. В диалог попадают только известные
// предупреждения маршрута и те, которые воспроизводит местный сериализатор.
const routeMessages = {
  docs:new Set(Object.values(docsWarnings)), word:new Set(Object.values(wordWarnings)),
};
const reviewCopy = 'Обработчик копирования сообщил о возможных потерях. Сверьте запись с исходником.';

function providerRecord(provider, tree, target) {
  try {
    const record = provider(structuredClone(tree),target);
    if (record==null) return null;
    const version = recordVersion(record);
    const {text, format, hint, target:destination} = record;
    if (version === 1 && !isFormat(format)) throw Error();
    checkString(text);
    if (!text.trim()) throw Error();
    const warnings = readWarnings(record.warnings,version).map(warning => warning.message);
    if (version === 1) {
      // Проверяем запись обработчика в заявленном формате, даже если
      // исходный черновик готов и обработчик не сообщил о потерях.
      const input = readInput(text, format);
      if (!input) throw Error();
      const checked = reviewInput(input);
      if (!checked.ready) throw Error();
      warnings.push(...checked.warnings);
    }
    return {text,format,target:destination,warnings,hint};
  } catch {
    throw Error('Проверьте результат подготовки формулы для копирования.');
  }
}

export function prepareCopy(draft, target, provider) {
  if (!draft.ready) throw Error(draft.error || 'Сначала введите формулу.');
  if (typeof target!=='string' || !Object.hasOwn(targets,target)) throw Error('Выберите цель копирования.');
  const outcome = copyOutcome(target);
  const {format} = outcome;
  const supplied = provider && providerRecord(provider,draft.tree,target);
  if (supplied != null) {
    if (typeof supplied.text !== 'string' || !supplied.text || supplied.target !== target ||
        (supplied.format!==undefined && supplied.format!==format) ||
        !Array.isArray(supplied.warnings) || supplied.warnings.some(w=>typeof w!=='string')) {
      throw Error('Проверьте результат подготовки формулы для копирования.');
    }
    let local;
    const checked = supplied.warnings.map(message=>{
      if (routeMessages[target]?.has(message) || draft.warnings.includes(message)) return message;
      local ??= serializeFormula(draft.tree,format).warnings;
      return local.includes(message) ? message : reviewCopy;
    });
    const advice = target==='docs' && argumentAdvice(draft.tree);
    const hint = supplied.hint===copyHints[target] ? copyHints[target] : 'Проверьте вставку.';
    return {target,format,outcome,text:copyText(supplied.text,target),warnings:unique(draft.warnings,checked),
      ...(advice || (supplied.hint ? {hint} : null))};
  }
  const {text,warnings} = serializeFormula(draft.tree,format);
  const {kinds} = draft;
  if (target === 'docs' && ['matrix','style','accent','enclosure'].some(k=>kinds.has(k))) {
    warnings.push('Google Docs может оставить запись текстом или изменить оформление. Проверьте результат после вставки.');
  }
  if (target === 'word' && ['accent','style','enclosure'].some(k=>kinds.has(k))) {
    warnings.push('Проверьте оформление и расположение знаков после вставки в Word.');
  }
  if (target==='docs' && /[\r\n\u0085\u2028\u2029]/.test(text)) {
    throw Error('Для Google Docs нужна однострочная запись. Выберите другой формат.');
  }
  return {format,target,outcome,text:target==='docs'?'\\('+text+'\\)':copyText(text,target),warnings:unique(draft.warnings,warnings),
    ...(target==='docs' ? argumentAdvice(draft.tree) : null)};
}
