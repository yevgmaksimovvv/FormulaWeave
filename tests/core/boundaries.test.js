import test from 'node:test';
import assert from 'node:assert/strict';
import { convertFormula, parseFormula, serializeFormula } from '../../src/core/index.js';

const tex = String.raw;
const linear = ['latex', 'mathlive', 'ascii', 'unicodemath'];
const math = body => '<math>' + body + '</math>';

function through(source, from, to) {
  const output = convertFormula(source, from, to);
  assert.equal(output.source, source);
  assert.deepEqual(parseFormula(output.text, to).tree, output.tree, output.text);
  return output;
}

test('двойная разметка пределов сохраняет обе границы в любом порядке', () => {
  for (const [low, high, position] of [['msub', 'msup', 'side'], ['munder', 'mover', 'limits']]) {
    const wrap = (type, base, label) => `<${type}>${base}<mi>${label}</mi></${type}>`;
    const operator = '<mo>∏</mo>';
    for (const head of [wrap(high, wrap(low, operator, 'r'), 's'), wrap(low, wrap(high, operator, 's'), 'r')]) {
      const result = through(math(head + '<mi>q</mi>'), 'mathml', 'omml');
      assert.deepEqual(result.warnings, []);
      assert.equal(result.tree.position, position);
      assert.equal(result.tree.sub.value, 'r');
      assert.equal(result.tree.sup.value, 's');
      assert.equal(result.tree.body.value, 'q');
    }
  }
});

test('повторные подписи одного вида не затирают друг друга', () => {
  const xml = math('<munder><munder><mo>∫</mo><mi>b</mi></munder><mi>a</mi></munder>');
  const { tree, warnings } = parseFormula(xml);
  assert.equal(tree.base.sub.value, 'b');
  assert.equal(tree.sub.value, 'a');
  assert.match(warnings.join(' '), /уровней пределов/);
});

test('соседние знаки и индексы разделяются до повторного разбора', () => {
  for (const format of ['ascii', 'unicodemath']) {
    for (const input of ['m!=24', 'a<-7', 'v_{12}3', 'p^{42}k', 'q_{u}t', 'j!=>4']) {
      const result = through(input, 'latex', format);
      assert.deepEqual(result.warnings, []);
    }
  }
  assert.equal(through('v_{12}3', 'latex', 'unicodemath').text, 'v_12 3');
  assert.equal(through('a<-7', 'latex', 'ascii').text, 'a< -7');
  assert.equal(parseFormula('p_{r+4}', 'unicodemath').tree.sub.type, 'row');
});

test('в Word после индекса и тела оператора пробел останавливает набор аргумента', () => {
  const cases = [
    [tex`\frac{\partial^3w}{\partial t^3}`, '(∂^3 w)/(∂t^3)'],
    [tex`j\cos s\sin t`, 'j cos⁡s sin⁡t'],
    [tex`\prod_{r=3}^{m}(8-r)`, '∏_(r=3)^m▒〖(8−r)〗'],
    [tex`\int_b^q e^{4u}\,du`, '∫_b^q▒〖e^(4u)〗 " "du'],
    [tex`\lim_{k\to 9}\frac{k+3}{2}`, 'lim_(k→9)⁡〖(k+3)/2〗'],
  ];
  for (const [input, text] of cases) {
    const result = through(input, 'latex', 'unicodemath');
    assert.equal(result.text, text);
    assert.deepEqual(result.warnings, []);
  }
});

test('составной символ остаётся целым основанием и целым индексом', () => {
  for (const format of linear) {
    const input = math('<msubsup><mi>QR</mi><mi>ab</mi><mn>8</mn></msubsup>');
    const output = convertFormula(input, 'mathml', format);
    const parsed = parseFormula(output.text, format).tree;
    assert.equal(parsed.type, 'script');
    assert.equal(serializeFormula(parsed.base, 'latex').text, 'QR');
    assert.equal(serializeFormula(parsed.sub, 'latex').text, 'ab');
    assert.equal(parsed.sup.value, '8');
    assert.match(output.warnings.join(' '), /структура/);
  }
});

test('десятичные запятые остаются внутри аргументов и ячеек', () => {
  for (const target of ['ascii', 'unicodemath']) {
    const xml = math('<mfrac><mn>12,75</mn><mn>3,10</mn></mfrac>');
    const { text } = convertFormula(xml, 'mathml', target);
    const tree = parseFormula(text, target).tree;
    assert.equal(tree.type, 'fraction');
    assert.equal(serializeFormula(tree.numerator, 'latex').text, '12,75');
    assert.equal(serializeFormula(tree.denominator, 'latex').text, '3,10');
    const matrix = through(tex`\begin{matrix}4,25&6\\&7,3\end{matrix}`, 'latex', target);
    assert.deepEqual(parseFormula(matrix.text, target).tree.rows.map(line => line.length), [2, 2]);
  }
});

test('вложенные скобки и разделители остаются на своём уровне', () => {
  const source = tex`\left(p\middle|q\middle|r\right)`;
  for (const target of [...linear, 'mathml', 'omml']) through(source, 'latex', target);
  const xml = convertFormula(source, 'latex', 'omml').text;
  assert.equal((xml.match(/<m:e>/g) ?? []).length, 3);
  assert.equal(serializeFormula(parseFormula(xml).tree, 'latex').text, source);
  const explicit = xml.replace('<m:endChr', '<m:sepChr m:val="∣"/><m:endChr');
  assert.deepEqual(parseFormula(explicit).tree, parseFormula(xml).tree);
  const other = xml.replace('<m:endChr', '<m:sepChr m:val=";"/><m:endChr');
  const converted = convertFormula(other, 'omml', 'latex');
  assert.equal(converted.text, tex`\left(p;q;r\right)`);
  assert.match(converted.warnings.join(' '), /Разделители/);
  for (const length of [64, 65]) {
    const output = convertFormula('{' + Array(length).fill('u').join('∣') + '}', 'unicodemath', 'omml');
    assert.equal((output.text.match(/<m:e>/g) ?? []).length, length === 64 ? 64 : 1);
    assert.equal(output.warnings.length, length === 64 ? 0 : 1);
  }
  assert.equal(through(tex`\left\{a\mid a<3\right\}`, 'latex', 'unicodemath').text, '{a∣a<3}');
});

test('посторонний текст в разделителях XML или JSON не становится командой', () => {
  for (const mark of [tex`]\sqrt`, tex`\omega`, '{z}', '[]', '%', '\\']) {
    const source = math(`<mfenced open="[" close="${mark}"><mi>u</mi></mfenced>`);
    const parsed = parseFormula(source, 'mathml');
    const modified = { ...parsed.tree, left: mark, right: ']' };
    for (const target of linear) {
      assert.throws(() => convertFormula(source, 'mathml', target), /разделитель/);
      assert.throws(() => serializeFormula(modified, target), /разделитель/);
    }
  }
});

test('комментарии LaTeX не включаются в формулу, экранированный процент остаётся', () => {
  const input = '4 % - 7\\foo\r\n+ 6\\text{\\%}';
  const output = convertFormula(input, 'latex', 'latex');
  assert.equal(output.source, input);
  assert.equal(output.text, '4+6\\text{\\%}');
  assert.match(output.warnings.join(' '), /Комментарии/);
  for (const format of ['latex', 'mathlive']) {
    const xml = math('<mtext>\\\\ \\% ^ ~ \\{ #</mtext>');
    assert.deepEqual(through(xml, 'mathml', format).warnings, []);
  }
});

test('пустые обязательные аргументы имеют диагностику, пустые ячейки допустимы', () => {
  const samples = [
    [tex`\frac{}{5}`, /числитель/], [tex`\frac{u}{}`, /знаменатель/],
    [tex`\sqrt{}`, /подкоренное/], ['√()', /подкоренное/],
    [math('<msqrt><mrow/></msqrt>'), /подкоренное/],
    [math('<mfrac><mtext> </mtext><mn>5</mn></mfrac>'), /числитель/],
  ];
  for (const [input, pattern] of samples) {
    const parsed = parseFormula(input);
    assert.equal(parsed.source, input);
    assert.match(parsed.warnings.join(' '), pattern);
    assert.match(serializeFormula(parsed.tree, 'mathml').warnings.join(' '), pattern);
  }
  assert.deepEqual(convertFormula('■(&@&)', 'unicodemath', 'omml').warnings, []);
});
