/** @import { FormulaFormat, InputFormat, FormulaWarning, Template } from './formula.js' */

export const formats = Object.freeze(/** @type {const} */ (['latex', 'unicodemath', 'ascii', 'mathml', 'omml']));
export const faces = Object.freeze(/** @type {const} */ (['normal', 'bold', 'italic', 'bold-italic']));
export const risks = Object.freeze(/** @type {const} */ ([
  'plain-text', 'appearance', 'argument-scope', 'matrix-grid', 'requires-import',
  'requires-source-editor', 'normalization', 'no-source', 'no-equation-structure',
]));

/** @param {unknown} value @returns {value is FormulaFormat} */
export function isFormat(value) {
  return formats.some(format => format === value);
}

/** @param {unknown} value @returns {value is InputFormat} */
export function isInputFormat(value) {
  return value === 'auto' || value === 'mathlive' || isFormat(value);
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

// Отсутствие поля допустимо лишь у прежних клиентов. Переданный null,
// строка, undefined или неизвестное число не выбирают прежнюю схему.
/** @param {unknown} data */
export function recordVersion(data) {
  if (!isRecord(data)) throw Error('Неверные данные формулы.');
  if (!('version' in data)) return 'legacy';
  if (Object.hasOwn(data, 'version') && data.version === 1) return 1;
  throw Error('Эта версия данных формулы не поддерживается.');
}

/** @param {unknown} item @returns {item is Template} */
export function isTemplate(item) {
  if (!isRecord(item) || Object.keys(item).some(key =>
    !['name', 'source', 'format', 'variant', 'color', 'review'].includes(key))) return false;
  const { source, format, variant, color } = item;
  return isFormat(format) && typeof source === 'string' && !!source.trim() &&
    (variant === null || faces.some(face => face === variant)) &&
    (color === null || typeof color === 'string' && /^#[\dA-F]{6}$/u.test(color)) &&
    (!('review' in item) || item.review === true);
}

/** @param {unknown} value @returns {value is FormulaWarning['code']} */
function warningCode(value) {
  return value === 'conversion' || value === 'import' || risks.some(risk => risk === value);
}

/**
 * @param {unknown} values
 * @param {1 | 'legacy'} version
 * @returns {FormulaWarning[]}
 */
export function readWarnings(values, version) {
  const invalid = 'Проверьте предупреждения при импорте.';
  if ((version !== 1 && version !== 'legacy') || !Array.isArray(values)) throw Error(invalid);
  const warnings = [];
  for (const value of values) {
    const entry = version === 'legacy' ? { code: 'import', message: value } : value;
    if (!isRecord(entry) || Object.keys(entry).length !== 2 || !warningCode(entry.code) || typeof entry.message !== 'string' ||
        !entry.message.trim() || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF]/u.test(entry.message)) {
      throw Error(invalid);
    }
    warnings.push({ code: entry.code, message: entry.message });
  }
  return warnings;
}
