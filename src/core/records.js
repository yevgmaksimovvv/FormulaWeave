/** @import { FormulaWarning, LegacyFormula } from '../contracts/formula.js' */
/** @import { FormulaNode } from '../contracts/tree.js' */
import { isFormat, isRecord, readWarnings, recordVersion } from '../contracts/input.js';
import { importWarnings } from './result-messages.js';
import { checkString, checkTree } from './tree.js';

/** @type {Record<FormulaWarning['code'], string>} */
const advice = {
  import: 'При импорте возможны потери. Сверьте структуру и начертание с исходником.',
  conversion: 'При преобразовании возможны потери. Сверьте запись с исходником.',
  'plain-text': 'После вставки формула может остаться обычным текстом.',
  appearance: 'Сверьте цвет и начертание с исходником.',
  'argument-scope': 'Сверьте границы аргументов с исходной формулой.',
  'matrix-grid': 'Проверьте число строк и столбцов матрицы.',
  'requires-import': 'Чтобы править уравнение, импортируйте запись в редактор формул.',
  'requires-source-editor': 'Для правки исходника нужен совместимый редактор.',
  normalization: 'Приложение может изменить запись. Сверьте результат с исходником.',
  'no-source': 'Исходник формулы недоступен.',
  'no-equation-structure': 'Структура уравнения недоступна.',
};

// Сторонний обработчик может сообщить о риске, но не о результате записи.
/** @param {FormulaWarning} warning */
export function importWarningText(warning) {
  if (warning.code === 'import' && Object.values(importWarnings).some(text => warning.message === text)) {
    return warning.message;
  }
  return advice[warning.code];
}

// Загружаем только данные формулы, без привязки к документу и утверждений
// об успешной вставке. Для v1 редактор заново разбирает исходную запись.
/**
 * @param {unknown} data
 * @returns {LegacyFormula}
 */
export function readFormulaMessage(data) {
  const invalid = 'Проверьте исходник и формат формулы.';
  if (!isRecord(data)) throw Error(invalid);
  const version = recordVersion(data);
  const { source, format } = data;
  if (!isFormat(format) || typeof source !== 'string' || !source.trim()) throw Error(invalid);
  checkString(source);
  const warnings = readWarnings(data.warnings, version).map(importWarningText);
  if (version === 1) {
    if (Object.keys(data).length !== 4) throw Error(invalid);
    return { source, format, warnings };
  }
  if ('kind' in data && data.kind !== 'formula') throw Error(invalid);
  if (!('tree' in data)) return { source, format, warnings };
  const tree = /** @type {FormulaNode} */ (structuredClone(data.tree));
  checkTree(tree, message => warnings.push(message));
  return { source, format, tree, warnings };
}
