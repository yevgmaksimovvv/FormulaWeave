import test from 'node:test';
import assert from 'node:assert/strict';
import { convertFormula, parseFormula, serializeFormula } from '../../src/core/index.js';
import { accent, enclosure, fence, fn, fraction, nary, root, row, script, style, symbol, text } from '../../src/core/tree.js';
import { sameOMMLRunStyles } from '../../src/core/omml-styles.js';
import { writeOMML } from '../../src/core/omml-output.js';

const blue = '#245BBC';
const red = '#B82238';
const token = (s, v = 'bold', c = blue) => style(symbol(s), v, c);
const simple = fraction(row([symbol('a'), symbol('+'), symbol('b')]), symbol('c'));
const tex = String.raw;

function checkOutput(tree, expected) {
  const snapshot = structuredClone(tree);
  const output = serializeFormula(tree, 'omml');
  assert.deepEqual(output.warnings, []);
  const parsed = parseFormula(output.text, 'omml');
  assert.deepEqual(parsed.warnings, []);
  assert.deepEqual(parsed.tree, expected);
  assert.deepEqual(serializeFormula(parsed.tree, 'omml'), output);
  assert.deepEqual(tree, snapshot);
  return output.text;
}

test('цвет и начертание доходят до каждого знака строки и обоих аргументов дроби', () => {
  for (const [variant, color] of [['bold', null], [null, blue], ['bold', blue]]) {
    const apply = s => token(s, variant, color);
    checkOutput(style(simple, variant, color), fraction(row(['a', '+', 'b'].map(apply)), apply('c')));
    checkOutput(style(parseFormula('x+2').tree, variant, color), row(['x', '+', '2'].map(apply)));
  }
  for (const tree of [style(style(symbol('x'), 'bold'), null, blue), style(style(symbol('x'), null, blue), 'bold')])
    checkOutput(tree, token('x'));
  const result = convertFormula(tex`\textcolor[HTML]{245BBC}{\mathbf{\frac{a+b}{c}}}`, 'latex', 'omml');
  assert.deepEqual(result.warnings, []);
  assert.equal((result.text.match(/<w:color w:val="245BBC"\/>/g) ?? []).length, 4);
  assert.equal((result.text.match(/<m:sty m:val="b"\/>/g) ?? []).length, 4);
});

test('у вложенных стилей сохраняются собственные диапазоны, тип текста, пробелы и индексы', () => {
  const source = style(row([
    text(' k '), symbol('k'), symbol('+'), style(symbol('b'), 'italic'),
    script(style(symbol('r'), null, red), symbol('i'), symbol('2')),
  ]), 'bold', blue);
  const expected = row([
    style(text(' k '), 'bold', blue), token('k'), token('+'), token('b', 'italic'),
    script(token('r', 'bold', red), token('i'), token('2')),
  ]);
  const xml = checkOutput(source, expected);
  assert.match(xml, /<m:nor\/>.*<m:t xml:space="preserve"> k <\/m:t>/);
  assert.match(serializeFormula(source, 'ascii').warnings.join(' '), /цвет/i);
});

test('оформление имени функции отдельно от подстрочных и надстрочных подписей и аргумента', () => {
  for (const position of ['side', 'limits', 'pre']) {
    const name = script(symbol('sin'), style(symbol('i'), 'italic', red), symbol('2'), position);
    const input = fn(style(name, null, blue), symbol('x'));
    const expected = fn(script(token('sin', null), token('i', 'italic', red), token('2', null), position), symbol('x'));
    const xml = checkOutput(input, expected);
    assert.equal((xml.match(/<m:sty m:val="p"\/>/g) ?? []).length, 1);
    assert.match(xml, /<m:sty m:val="p"\/>.*?<m:t>sin<\/m:t>/);
    assert.match(xml, /<\/m:fName><m:e><m:r><m:t>x<\/m:t>/);
  }
  checkOutput(style(fn(symbol('sin'), symbol('x')), null, blue), fn(token('sin', null), token('x', null)));
});

test('одинаковый XML не доказывает сохранность групп, границ текста, функций и индексов', () => {
  const initial = style(simple, 'bold', blue);
  const parsed = parseFormula(serializeFormula(initial, 'omml').text, 'omml').tree;
  for (const change of [
    t => { t.numerator.children[0].body.kind = 'operator'; },
    t => { t.numerator.children[0].body.value = 'b'; },
    t => { t.numerator.children[1].variant = 'italic'; },
    t => { t.numerator.children[1].color = red; },
    t => { t.numerator.children[2].body = text('b'); },
    t => { t.bar = 'noBar'; },
    t => { [t.numerator, t.denominator] = [t.denominator, t.numerator]; },
  ]) {
    const changed = structuredClone(parsed);
    change(changed);
    assert.equal(sameOMMLRunStyles(initial, changed, writeOMML(changed, () => {})), false);
  }
  const pairs = [
    [style(fn(symbol('sin'), symbol('x')), 'bold', blue), fn(token('x'), token('sin'))],
    [style(script(symbol('x'), null, symbol('2')), 'bold', blue), script(token('x'), token('2'), null)],
    [style(script(symbol('x'), symbol('2'), null), 'bold', blue), script(token('x'), token('2'), null, 'pre')],
  ];
  for (const [original, changed] of pairs)
    assert.equal(sameOMMLRunStyles(original, changed, writeOMML(changed, () => {})), false);
  const grouped = convertFormula(tex`x+\mathbf{a+b}`, 'latex', 'omml');
  const flattened = parseFormula(grouped.text, 'omml').tree;
  assert.equal(serializeFormula(flattened, 'omml').text, grouped.text);
  assert.match(grouped.warnings.join(' '), /структура/);
});

test('неподтверждённое оформление пустых ячеек, составных токенов и знаков вне m:r даёт предупреждение', () => {
  const x = symbol('x');
  const matrix = { type: 'matrix', layout: 'matrix', rows: [[x, row([])], [symbol('y'), symbol('z')]] };
  for (const body of [
    matrix, symbol('AB'), nary('∑', symbol('i'), symbol('n'), x), root(x),
    fence('(', x, ')'), accent(x, '\u0302', 'over'), enclosure(x, 'box'),
  ]) {
    assert.match(serializeFormula(style(body, 'bold', blue), 'omml').warnings.join(' '), /структура/, body.type);
  }
  const specialText = serializeFormula(style(text('A'), 'double-struck', blue), 'omml');
  assert.match(specialText.warnings.join(' '), /текстовой вставке/i);
  assert.match(specialText.warnings.join(' '), /структура/);
  const inside = root(style(row([symbol('x'), symbol('+'), symbol('1')]), 'bold', blue));
  checkOutput(inside, root(row([token('x'), token('+'), token('1')])));
});
