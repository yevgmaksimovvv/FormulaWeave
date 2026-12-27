/** @import { CopyTarget, Destination, FormulaFormat, LossRisk, WordReadback } from '../contracts/formula.js' */
import { isFormat } from '../contracts/input.js';

// Способ правки относится к виду объекта. Сам вид ещё нужно установить
// в принимающем приложении. В частности, у картинки нет доступного исходника.
export const resultKinds = Object.freeze({
  equation: Object.freeze({ kind: 'native-equation', edit: 'in-place' }),
  object: Object.freeze({ kind: 'source-object', edit: 'reopen-source' }),
  text: Object.freeze({ kind: 'text', edit: 'edit-text' }),
  image: Object.freeze({ kind: 'image', edit: 'replace-image' }),
});

// Описание маршрута не содержит формулу, полномочия на запись или
// подтверждение вставки. Локальный повторный разбор не меняет receiver.
/**
 * @template {Destination} T
 * @param {T} destination
 * @param {...LossRisk} risks
 * @returns {Readonly<T & { risks: readonly LossRisk[]; receiver: null }>}
 */
function prepared(destination, ...risks) {
  const outcome = { ...destination, risks: Object.freeze(risks), receiver: null };
  Object.freeze(outcome);
  return outcome;
}

const { equation, object, text } = resultKinds;
const wordCopy = prepared({ route: 'word-copy', format: 'mathml', expected: equation }, 'plain-text', 'appearance');
const docsCopy = prepared({ route: 'docs-copy', format: 'latex', expected: equation },
  'plain-text', 'argument-scope', 'matrix-grid', 'appearance');

/** @param {CopyTarget} target */
export function copyOutcome(target) {
  if (target === 'word') return wordCopy;
  if (target === 'docs') return docsCopy;
  if (!isFormat(target)) throw Error('Выберите назначение копирования формулы.');
  return prepared({ route: 'text-copy', format: target, expected: text }, 'requires-import');
}

/** @param {FormulaFormat} format */
export function fileOutcome(format) {
  if (!isFormat(format)) throw Error('Выберите формат файла формулы.');
  return prepared({ route: 'source-file', format, expected: text }, 'requires-import');
}

export const templateOutcome = prepared({ route: 'library-template', format: 'json', expected: object }, 'requires-source-editor');
export const wordOutcome = prepared({ route: 'word-insert', format: 'omml', expected: equation }, 'normalization');
export const docxOutcome = prepared({ route: 'word-docx', format: 'docx', expected: equation }, 'normalization');
export const writerOutcome = prepared({ route: 'writer-docx', format: 'docx', expected: equation }, 'matrix-grid', 'appearance');
export const mathOutcome = prepared({ route: 'math-import', format: 'mathml', expected: equation }, 'argument-scope', 'appearance');

// Описывает случай, когда доступна только картинка. Это не цель копирования.
export const imageOutcome = prepared({ route: 'image-only', format: 'image', expected: resultKinds.image },
  'no-source', 'no-equation-structure');

/** @param {'exact' | 'asterisk'} match @returns {WordReadback} */
export function wordReadback(match) {
  if (match !== 'exact' && match !== 'asterisk') throw Error('Не удалось подтвердить вставку.');
  return Object.freeze({ ...wordOutcome, receiver: Object.freeze({
    kind: equation.kind, check: 'readback', edit: null,
  }) });
}
