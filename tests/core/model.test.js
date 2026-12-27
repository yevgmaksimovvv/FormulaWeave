import assert from 'node:assert/strict';
import test from 'node:test';
import { checkConversions, checkTex } from '../../bench/baseline-core.mjs';
import { parseFormula, serializeFormula, convertFormula } from '../../src/core/index.js';
import { inspectTree } from '../../src/core/inspection.js';
import { readInput, reviewInput } from '../../src/core/model.js';
import { previewFile } from '../../src/files/model.js';

test('эталоны #117 без браузера — пять форматов, стили, пропуски, пределы и неверные записи', () => {
  const { pairs, forward, reverse, refused, warnings } = checkConversions();
  assert.equal(pairs, 75);
  assert.equal(forward, 12);
  assert.equal(reverse, 13);
  assert.deepEqual(Object.keys(refused).sort(), ['ascii', 'latex', 'mathml', 'omml', 'unicodemath']);
  assert.equal(warnings.stacked.mathml.length, 2);
  assert.equal(checkTex().harnessEdit, true);
});

test('выбор преобразователя не приводит имя формата к строке и не читает прототип', () => {
  const tree = parseFormula('a/b').tree;
  for (const format of ['constructor', '__proto__', 'toString', ['latex'], { toString: () => 'ascii' }]) {
    assert.throws(() => parseFormula('x', format), /входной формат/);
    assert.throws(() => readInput('x', format), /формат ввода/);
    assert.throws(() => serializeFormula(tree, format), /выходной формат/);
    assert.throws(() => convertFormula('a/b', null, format), /выходной формат/);
  }
  assert.throws(() => serializeFormula(tree, 'auto'), /выходной формат/);
  assert.deepEqual(convertFormula('a/b', null, 'latex'), convertFormula('a/b', 'auto', 'latex'));
});

test('проверка исходника не требует поля, состояния сеанса и привязки документа', () => {
  assert.equal(readInput(' \n'), null);
  for (const source of ['\\input{x}', '<script/>', '\\href{x}{y}']) {
    assert.throws(() => readInput(source), /исполняемых команд/);
  }
  const input = readInput('  \\frac{x}{}  ');
  assert.equal(input.source, '  \\frac{x}{}  ');
  assert.equal(input.format, 'latex');
  const review = reviewInput(input, inspectTree(input.tree));
  assert.equal(review.ready, false);
  assert.equal(review.error, 'Заполните знаменатель дроби.');
  assert.deepEqual(review.warnings, ['В дроби не заполнен знаменатель.']);
  assert.throws(() => readInput('подпись', 'auto', { ...input.tree, denominator: undefined }), /узел дерева/);

  const operator = parseFormula('\\sum_{i=1}^{n}').tree;
  const tree = { type: 'row', children: [operator, parseFormula('x').tree] };
  const imported = readInput('подпись', 'auto', tree);
  tree.children.pop();
  assert.equal(imported.tree.children.length, 2);
  const supplied = reviewInput(imported);
  assert.equal(supplied.ready, true);
  assert.equal(supplied.detachedAdvice, true);
  assert.match(supplied.warnings.join(' '), /слагаемого/);
});

test('файл сохраняет порядок предупреждений о матрице и о повторном разборе', () => {
  assert.deepEqual(previewFile({ text: 'matrix(a,b;c)', extension: '.txt' }).warnings, [
    'В строках матрицы разное число ячеек. Проверьте столбцы после переноса.',
    'Выровняйте строки в поле «Быстрый ввод», чтобы на холсте не появились лишние ячейки.',
  ]);
  assert.deepEqual(previewFile({ text: 'matrix(a;)', extension: '.txt' }).warnings, [
    'В матрице есть пустые ячейки.',
    'Визуальное поле может пропустить последнюю пустую строку матрицы. Правьте запись в строке ввода.',
  ]);
  assert.deepEqual(previewFile({ text: '<math><mi>AB</mi></math>', extension: '.mml' }).warnings, [
    'При повторном разборе изменилась структура записи. Сверьте результат с исходником.',
  ]);
  assert.throws(() => previewFile({ text: '\\placeholder{}', extension: '.tex' }), /Заполните/);
});
