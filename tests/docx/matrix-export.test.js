import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { parseFormula } from '../../src/core/index.js';
import { fence, fraction, matrix, row, style, symbol, text } from '../../src/core/tree.js';
import { formulaDocx, openDocx, prepareFormulaExport } from '../../src/docx/index.js';
import { main, xmlText } from './fixtures.js';

const grid = lines => matrix(lines, assert.fail);
const empty = () => row([]);
const read = bytes => {
  const { objects } = openDocx(bytes);
  assert.equal(objects.length, 1);
  const formula = parseFormula(objects[0].omml, 'omml');
  assert.deepEqual(formula.warnings, []);
  return formula.tree;
};

function frozen(node) {
  if (!node || typeof node !== 'object') return node;
  for (const child of Object.values(node)) frozen(child);
  return Object.freeze(node);
}

function copies(tree, expected, count) {
  const snapshot = structuredClone(tree);
  const original = formulaDocx(tree);
  const { bytes, writer, warning } = prepareFormulaExport(frozen(tree));
  assert.equal(warning, undefined);
  assert.equal(writer.count, count);
  assert.deepEqual(bytes, original);
  assert.deepEqual(read(bytes), snapshot);
  assert.deepEqual(read(writer.bytes), expected);
  assert.deepEqual(tree, snapshot);
  const parts = unzipSync(bytes);
  const adapted = unzipSync(writer.bytes);
  assert.deepEqual(Object.keys(adapted), Object.keys(parts));
  for (const name of Object.keys(parts)) if (name !== main) assert.deepEqual(adapted[name], parts[name]);
  const before = xmlText(bytes);
  const after = xmlText(writer.bytes);
  assert.deepEqual(after.match(/<m:t\b[^>]*>[^<]+<\/m:t>/g), before.match(/<m:t\b[^>]*>[^<]+<\/m:t>/g));
  const occurrences = value => (value.match(/<m:nor\/>/g) ?? []).length;
  assert.equal(occurrences(after) - occurrences(before), count);
  assert.deepEqual(prepareFormulaExport(tree).writer.bytes, writer.bytes);
  assert.equal(prepareFormulaExport(expected).writer, null);
  return writer;
}

test('LibreOffice — пустые края, строки, столбцы и полностью пустые матрицы', () => {
  const vacant = empty();
  for (const [height, width] of [[1, 1], [1, 5], [5, 1], [3, 4], [4, 3], [6, 6]]) {
    for (const mask of [
      (r, c) => r === 0 || c === width - 1,
      (r, c) => c === 0 || r === height - 1,
      (r, c) => (r + c) % 2 === 0,
      () => true,
    ]) {
      const holes = [];
      const rows = Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => {
        if (!mask(r, c)) return symbol(String((r + 1) * 10 + c));
        holes.push([r + 1, c + 1]);
        return vacant;
      }));
      const expected = grid(rows.map(line => line.map(item => item === vacant ? text('') : item)));
      const writer = copies(grid(rows), expected, holes.length);
      assert.deepEqual(writer.grids, [{ rows: height, columns: width, holes }]);
    }
  }
});

test('LibreOffice — текстовые ячейки, пробелы, нули и оформление остаются на своих местах', () => {
  const items = [text(''), text(' '), text(' '), text('  '), text('данные'), symbol('0'),
    style(symbol('b'), 'bold', '#0E4AC1'), fraction(symbol('1'), symbol('3'))];
  const before = grid([[...items, empty()]]);
  const after = grid([[...items, text('')]]);
  const writer = copies(before, after, 1);
  assert.deepEqual(writer.grids[0].holes, [[1, 9]]);
  assert.equal(prepareFormulaExport(grid([items])).writer, null);
  assert.equal(prepareFormulaExport(symbol('x')).writer, null);
});

test('LibreOffice — вложенные матрицы, скобки и пределы изменения внутри формулы', () => {
  const make = blank => fence('[', grid([
    [fraction(symbol('u'), grid([[symbol('n'), blank], [blank, symbol('7')]])), blank],
    [symbol('2'), style(symbol('v'), 'italic', '#245BBC')],
  ]), ']');
  const writer = copies(make(empty()), make(text('')), 3);
  assert.deepEqual(writer.grids.map(item => item.holes), [[[1, 2]], [[1, 2], [2, 1]]]);
});

test('LibreOffice — обычные строки eqArr и авторский пустой текст сохраняются как есть', () => {
  const lines = matrix([[symbol('u')], [symbol('v')]], assert.fail, 'equations');
  const make = blank => row([lines, symbol('+'), grid([[text(''), blank, symbol('8')]])]);
  const writer = copies(make(empty()), make(text('')), 1);
  const equations = bytes => xmlText(bytes).match(/<m:eqArr>.*?<\/m:eqArr>/s)[0];
  assert.equal(equations(writer.bytes), equations(formulaDocx(make(empty()))));
  assert.equal(prepareFormulaExport(lines).writer, null);
});

test('LibreOffice — проверка оригинала остаётся обязательной, неоднозначные сетки отвергаются', () => {
  const irregular = { type: 'matrix', layout: 'matrix', rows: [[symbol('1'), empty()], [symbol('2')]] };
  for (const tree of [
    irregular, style(grid([[symbol('x'), empty()]]), 'bold'),
    grid([[symbol('x'), style(empty(), 'italic')]]), grid([[fraction(empty(), symbol('3')), empty()]]),
    matrix([[symbol('u')], [empty()]], assert.fail, 'equations'),
    grid([[symbol('AB', 'identifier'), empty()]]),
  ]) {
    assert.throws(() => formulaDocx(tree));
    assert.throws(() => prepareFormulaExport(tree));
  }
});

test('LibreOffice — превышение лимита при добавлении текста сохраняет обычный экспорт', () => {
  const tree = grid(Array.from({ length: 50 }, () => Array.from({ length: 64 }, empty)));
  const prepared = prepareFormulaExport(tree);
  assert.equal(prepared.writer, null);
  assert.match(prepared.warning, /Доступна обычная копия/);
  assert.deepEqual(prepared.bytes, formulaDocx(tree));
});
