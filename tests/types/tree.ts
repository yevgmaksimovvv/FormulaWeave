import type { FormulaNode } from '../../src/contracts/tree.js';
import { checkTree, diagnostics, fraction, matrix, root, row, script, symbol } from '../../src/core/tree.js';

const { warn } = diagnostics();
const x = symbol('x');
const ratio = fraction(x, root(symbol('2')));
const tree: FormulaNode = matrix([[ratio, row([])]], warn);
checkTree(tree, warn);
checkTree(ratio.denominator, warn);

// @ts-expect-error Неизвестный вид узла в поддереве.
fraction(x, { type: 'unknown' });
// @ts-expect-error Для вызова конструктора нужен знаменатель.
fraction(x);
// @ts-expect-error В готовом узле знаменатель тоже обязателен.
checkTree({ type: 'fraction', numerator: x, bar: 'bar' }, warn);
// @ts-expect-error Для пустой ячейки нужен row([]).
matrix([[null]], warn);
// @ts-expect-error Узел индекса требует нижнюю или верхнюю позицию.
script(x, null, null);
