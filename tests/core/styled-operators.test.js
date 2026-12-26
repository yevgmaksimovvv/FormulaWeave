import test from 'node:test';
import assert from 'node:assert/strict';
import { convertFormula, parseFormula } from '../../src/core/index.js';

const math = expr => '<math>' + expr + '</math>';
const mo = (sign, attrs = '') => `<mo${attrs ? ' ' + attrs : ''}>${sign}</mo>`;
const mi = value => `<mi>${value}</mi>`;
const face = (expr, attrs = 'mathcolor="navy"') => `<mstyle ${attrs}>${expr}</mstyle>`;
const apply = mo('&#x2061;');

function toOffice(expr) {
  const source = math(expr);
  const output = convertFormula(source, 'mathml', 'omml');
  assert.equal(output.source, source);
  assert.deepEqual(parseFormula(output.text, 'omml').tree, output.tree);
  return output;
}

test('скобки разного цвета не меняют границы аргумента и цвет его содержимого', () => {
  const open = mo('[', 'fence="true" mathcolor="blue"');
  const close = face('<mrow>' + mo(']', 'separator="false"') + '</mrow>', 'mathvariant="bold"');
  const inside = mi('v') + mo('+') + '<mi mathcolor="teal">j</mi>';
  const { tree, warnings, text } = toOffice(mi('tan') + apply + open + inside + close + mo('−') + mi('q'));
  const [call, minus, outside] = tree.children;
  assert.equal(call.type, 'function');
  assert.equal(call.body.type, 'fence');
  assert.equal(call.body.left + call.body.right, '[]');
  const [v, plus, j] = call.body.body.children;
  assert.deepEqual([v.value, plus.value, j.body.value, minus.value, outside.value], ['v', '+', 'j', '−', 'q']);
  assert.equal(j.color, '#008080');
  assert.match(warnings.join(' '), /оформление скобок/i);
  assert.match(text, /<m:func>.*<m:e><m:d>.*<\/m:d><\/m:e><\/m:func>/);
});

test('цвет и начертание невидимого знака применения не удаляют функцию', () => {
  const markers = [mo('⁡', 'mathvariant="italic"'), mo('&#8289;', 'mathcolor="#56BC43"'),
    face(face(apply), 'mathvariant="normal"')];
  for (const mark of markers) {
    const result = toOffice(mi('cos') + mark + face(mo('(')) + mi('k') + mo(')'));
    assert.equal(result.tree.name.value, 'cos');
    assert.equal(result.tree.body.body.value, 'k');
    assert.match(result.warnings.join(' '), /знака применения/);
    assert.match(result.warnings.join(' '), /скобок/);
  }
});

test('вложенные пределы сохраняют собственные стили и не окрашивают тело суммы', () => {
  const lower = '<munder mathcolor="#875441">' + mo('∑') + mi('p') + '</munder>';
  const head = '<mover>' + lower + '<mi mathvariant="bold">z</mi></mover>';
  const output = toOffice(head + mi('q'));
  assert.equal(output.tree.type, 'nary');
  assert.equal(output.tree.operator, '∑');
  assert.equal(output.tree.position, 'limits');
  assert.equal(output.tree.sub.color, '#875441');
  assert.equal(output.tree.sub.body.value, 'p');
  assert.equal(output.tree.sup.variant, 'bold');
  assert.equal(output.tree.sup.body.value, 'z');
  assert.equal(output.tree.body.value, 'q');
  assert.match(output.warnings.join(' '), /знака оператора/);
});

test('оформленный оператор связывается с группой, в том числе через знак применения', () => {
  const limits = '<msubsup>' + mo('∫', 'mathcolor="purple"') + mi('a') + mi('b') + '</msubsup>';
  for (const marker of ['', apply, face(apply)]) {
    const result = toOffice(limits + marker + mo('(') + mi('r') + mo('+') + mi('t') + mo(')'));
    assert.equal(result.tree.type, 'nary');
    assert.equal(result.tree.position, 'side');
    assert.equal(result.tree.sub.value, 'a');
    assert.equal(result.tree.sup.value, 'b');
    assert.deepEqual(result.tree.body.body.children.map(n => n.value), ['r', '+', 't']);
    assert.match(result.warnings.join(' '), /знака оператора/);
  }
  const visible = toOffice(face(mo('∏')) + mi('r'));
  assert.equal(visible.tree.body.value, 'r');
});

test('скобки с отключённой группировкой остаются отдельными знаками внутри mstyle', () => {
  for (const attrs of ['fence="false"', 'separator="true"', 'separator="true" fence="true"']) {
    const part = face(mo('(', attrs)) + mi('v') + face(mo(')', attrs));
    const standalone = parseFormula(math(part));
    assert.deepEqual(standalone.tree.children.map(n => n.body?.value ?? n.value), ['(', 'v', ')']);
    const result = toOffice(mi('sin') + apply + part);
    assert.doesNotMatch(result.text, /<m:func>|<m:d>/);
    assert.match(result.warnings.join(' '), /границы аргумента/);
  }
});

test('цветной плюс не становится аргументом, оформленный разделитель не становится оператором', () => {
  const { tree } = toOffice(mo('∑') + face(mo('+')) + mi('j'));
  assert.equal(tree.children[0].type, 'nary');
  assert.deepEqual(tree.children[0].body, { type: 'row', children: [] });
  assert.equal(tree.children[1].body.value, '+');
  for (const sign of ['⁡', '∏']) {
    const result = convertFormula(math(mi('p') + face(mo(sign, 'separator="true"')) + mi('r')), 'mathml', 'omml');
    assert.doesNotMatch(result.text, /<m:func>|<m:nary>/);
    assert.match(result.warnings.join(' '), /разделител/);
  }
});

test('оформление акцента и всего выражения имеет разную область действия', () => {
  const body = '<mover accent="true">' + mi('u') + face(mo('^')) + '</mover>';
  const marked = toOffice(body);
  assert.equal(marked.tree.type, 'accent');
  assert.equal(marked.tree.mark, '\u0302');
  assert.match(marked.warnings.join(' '), /акцента/);
  const entire = parseFormula(math(face(mo('(') + mi('r') + mo(')'))));
  assert.equal(entire.tree.type, 'style');
  assert.equal(entire.tree.body.type, 'fence');
  assert.deepEqual(entire.warnings, []);
});
