import test from 'node:test';
import assert from 'node:assert/strict';
import { convertFormula, parseFormula, serializeFormula } from '../../src/core/index.js';

const tex = String.raw;
const math = body => '<math>' + body + '</math>';
const mo = value => '<mo>' + value + '</mo>';
const mi = value => '<mi>' + value + '</mi>';

test('соседние буквы не превращаются в имена клавиатурных команд', () => {
  for (const word of ['pi', 'oo', 'cos', 'root', 'sum', 'theta']) {
    const source = `\\textcolor{green}{q}+\\frac{7}{${word}}`;
    for (const format of ['ascii', 'unicodemath']) {
      const result = convertFormula(source, 'latex', format);
      assert.equal(result.source, source);
      assert.equal(convertFormula(result.text, format, 'latex').text, `q+\\frac{7}{${word}}`);
      assert.match(result.warnings.join(' '), /цвет/);
      assert.doesNotMatch(result.warnings.join(' '), /структура/);
    }
  }
  assert.equal(parseFormula('pi', 'ascii').tree.value, 'π');
  assert.equal(parseFormula('oo', 'ascii').tree.value, '∞');
});

test('прежнее предупреждение не отменяет проверку других изменений', () => {
  const input = math('<mi mathcolor="#5A8BC3">p</mi><mo>+</mo><msup><mi>RS</mi><mn>4</mn></msup>');
  for (const format of ['ascii', 'unicodemath']) {
    const result = convertFormula(input, 'mathml', format);
    assert.ok(result.warnings.some(w => w.includes('цвет')));
    assert.ok(result.warnings.some(w => w.includes('структура')));
    const parsed = parseFormula(result.text, format).tree;
    assert.equal(parsed.children[2].base.type, 'row');
    assert.deepEqual(parsed.children[2].base.children.map(n => n.value), ['R', 'S']);
  }
});

test('запятая внутри степени корня не отделяет подкоренное выражение', () => {
  const expression = tex`\text{длина }\sqrt[4,75]{t+6}`;
  const result = convertFormula(expression, 'latex', 'ascii');
  assert.match(result.text, /root\(\{4,75\},t\+6\)/);
  assert.match(result.warnings.join(' '), /Unicode/);
  assert.deepEqual(parseFormula(result.text, 'ascii').tree, result.tree);
});

test('функция с отдельными mo получает всё выражение внутри скобок', () => {
  const term = mi('tan') + mo('&#x2061;') + mo('(') + mi('q') + mo('−') + mi('v') + mo(')');
  const result = convertFormula(math(term + mo('+') + mi('z')), 'mathml', 'omml');
  const [call, plus, outside] = result.tree.children;
  assert.equal(call.type, 'function');
  assert.equal(call.body.type, 'fence');
  assert.deepEqual(call.body.body.children.map(n => n.value), ['q', '−', 'v']);
  assert.equal(plus.value, '+');
  assert.equal(outside.value, 'z');
  assert.match(result.text, /<\/m:fName><m:e><m:d>.*<\/m:d><\/m:e><\/m:func>/);
  assert.deepEqual(parseFormula(result.text, 'omml').tree, result.tree);
  assert.deepEqual(result.warnings, []);
});

test('оператор в скобках получает вложенную функцию до связывания внешней группы', () => {
  const call = mi('cos') + mo('⁡') + mo('(') + mi('u') + mo(')');
  const expr = mo('[') + mo('∏') + call + mo(']') + mo('+') + mo('(') + mo('∑') + mi('v') + mo(')');
  const result = convertFormula(math(expr), 'mathml', 'omml');
  const [product, , sum] = result.tree.children;
  assert.equal(product.type, 'fence');
  assert.equal(product.body.operator, '∏');
  assert.equal(product.body.body.name.value, 'cos');
  assert.equal(product.body.body.body.body.value, 'u');
  assert.equal(sum.type, 'fence');
  assert.equal(sum.body.operator, '∑');
  assert.equal(sum.body.body.value, 'v');
  assert.deepEqual(parseFormula(result.text).tree, result.tree);
});

test('парные знаки, отдельные скобки и предел вложенности плоского MathML', () => {
  const literal = math('<mo fence="false">(</mo><mi>p</mi><mo fence="false">)</mo>');
  const preserved = convertFormula(literal, 'mathml', 'mathml');
  assert.equal(preserved.tree.type, 'row');
  assert.deepEqual(preserved.warnings, []);
  assert.deepEqual(parseFormula(preserved.text).tree, preserved.tree);
  const pair = mo('(') + mi('b') + mo(')');
  const chain = parseFormula(math(pair.repeat(1000))).tree;
  assert.equal(chain.children.length, 1000);
  assert.ok(chain.children.every(item => item.type === 'fence'));
  for (const expr of [mo('(').repeat(1000) + mi('t') + mo(')').repeat(1000), mo('∑').repeat(1000) + mi('k')]) {
    assert.throws(() => parseFormula(math(expr)), /вложенных конструкций/);
  }
});

test('вспомогательные поля редактора у row не могут подменить символ или разделитель', () => {
  const row = { type: 'row', children: [parseFormula('h').tree, parseFormula('z').tree] };
  const blank = { type: 'row', children: [] };
  const wrap = [
    node => ({ type: 'style', body: node, variant: 'bold', color: null }),
    node => ({ type: 'function', name: node, body: parseFormula('z').tree }),
    node => ({ type: 'fence', left: '[', right: ']', body: { type: 'row', children: [node] } }),
  ];
  for (const make of wrap) for (const original of [row, blank]) {
    for (const extra of [{ kind: 'identifier' }, { kind: 'identifier', value: 'SHADOW' },
      { kind: 'operator', value: '∣' }, { kind: 'identifier', value: { toString: false } }]) {
      for (const format of ['mathml', 'omml', 'latex', 'mathlive', 'ascii', 'unicodemath']) {
        assert.deepEqual(serializeFormula(make({ ...original, ...extra }), format), serializeFormula(make(original), format));
      }
    }
  }
});
