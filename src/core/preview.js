/** @import { FormulaNode } from '../contracts/tree.js' */
/** @import { inspectTree } from './inspection.js' */
import { blank } from './tree.js';
import { serializeFormula } from './index.js';
import { unsafeTex } from './model.js';

// Файл и редактор предупреждают об одних и тех же ограничениях до открытия
// формулы. Эта проверка не создаёт поле и не восстанавливает позицию курсора.
export const maxVisualMatrixCells = 256;

/** @param {ReturnType<typeof inspectTree>} inspection @param {number} slots */
export function matrixRestriction({ cells, matrices }, slots) {
  if (cells > maxVisualMatrixCells) return `Для визуального ввода доступно до ${maxVisualMatrixCells} ячеек на формулу. Правьте запись в строке ввода.`;
  for (const { rows } of matrices) {
    if (rows.some(line => line.length !== rows[0].length))
      return 'Выровняйте строки в поле «Быстрый ввод», чтобы на холсте не появились лишние ячейки.';
    if (!slots && rows[0].length === 1 && blank(rows[rows.length - 1][0]))
      return 'Визуальное поле может пропустить последнюю пустую строку матрицы. Правьте запись в строке ввода.';
  }
  return '';
}

/**
 * @param {FormulaNode} tree
 * @param {ReturnType<typeof inspectTree>} inspection
 * @param {number} slots
 */
export function previewRecord(tree, inspection, slots) {
  const restriction = matrixRestriction(inspection, slots);
  if (restriction) return { text: null, warnings: [restriction] };
  if (inspection.count > 2400) return {
    text: null, warnings: ['Крупная формула доступна в строке ввода и в описании структуры.'],
  };
  try {
    const view = serializeFormula(tree, 'mathlive');
    if (view.text.length > 12000 || unsafeTex(view.text)) throw Error();
    return view;
  } catch {
    return unavailablePreview();
  }
}

export function unavailablePreview() {
  return { text: null, warnings: ['Для этой записи визуальный ввод недоступен. Используйте строку ввода.'] };
}
