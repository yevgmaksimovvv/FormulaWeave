import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFormula, prepareFormulaCopy } from '../../src/clipboard/index.js';

const tree = { type: 'symbol', kind: 'identifier', value: 'r' };
function serializer(text, format, warnings = []) {
  return {
    serializeFormula(input, actual) {
      assert.equal(input, tree);
      assert.equal(actual, format);
      return { text, warnings };
    },
  };
}

function copy(types = []) {
  const calls = [];
  return {
    type: 'copy', cancelable: true, calls,
    clipboardData: { types, setData(type, text) { calls.push([type, text]); } },
    preventDefault() { this.defaultPrevented = true; },
  };
}

test('Цель Google Документы даёт одну строку LaTeX в скобках, без HTML', () => {
  const expr = '\\frac{8}{\\sqrt{r}}';
  const prepared = prepareFormulaCopy(tree, 'docs', serializer('  ' + expr + ' ', 'latex', ['Проверка']));
  assert.equal(prepared.text, '\\(' + expr + '\\)');
  assert.equal(prepared.format, 'latex');
  assert.equal(prepared.target, 'docs');
  assert.ok(prepared.warnings.includes('Проверка'));
  const event = copy();
  assert.ok(copyFormula(event, prepared));
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(event.calls, [['text/plain', prepared.text]]);
});

test('Цель Word использует только текст MathML, предупреждает об акцентах и начертании', () => {
  const xml = '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>r</mi></math>';
  const prepared = prepareFormulaCopy(tree, 'word', serializer(xml, 'mathml'));
  assert.equal(prepared.format, 'mathml');
  assert.equal(prepared.text, xml);
  assert.match(prepared.warnings.join(' '), /акценты.*начертание/);
  const event = copy();
  assert.equal(copyFormula(event, prepared), true);
  assert.deepEqual(event.calls, [['text/plain', xml]]);
});

test('Чистые форматы используют собственный сериализатор ядра без оболочки', () => {
  for (const format of ['latex', 'unicodemath', 'ascii', 'omml', 'mathml']) {
    const actual = prepareFormulaCopy(tree, format, serializer('r', format, ['Проверка']));
    assert.deepEqual(actual, { text: 'r', format, target: format, warnings: ['Проверка'] });
  }
  for (const invalid of ['html', 'auto', '__proto__', null]) {
    assert.throws(() => prepareFormulaCopy(tree, invalid, serializer('r', 'latex')), /назначение/);
  }
});

test('Перед вставкой в Google Документы указаны риски для выделения, матрицы и неизвестных команд', () => {
  const warnings = text => prepareFormulaCopy(tree, 'docs', serializer(text, 'latex')).warnings.join(' ');
  for (const name of ['mathbf', 'boldsymbol', 'bm']) assert.match(warnings('\\' + name + '{r}'), /жирное/);
  assert.match(warnings('\\begin{matrix}r&8\\end{matrix}'), /Матрица/);
  assert.match(warnings('\\unverified{r}'), /команд.*текстом/);
  assert.doesNotMatch(warnings('\\frac{a}{b}'), /Матрица|жирное|не подтверждена/);
});

test('При нештатных данных команда копирования не выдаёт ложного успеха', () => {
  for (const invalid of [null, '', '  ', 'r\0w', '\ud800', 'r\ns', 'r\u2028s', 'r'.repeat(131069)]) {
    assert.throws(() => prepareFormulaCopy(tree, 'docs', serializer(invalid, 'latex')));
  }
  const prepared = prepareFormulaCopy(tree, 'docs', serializer('r', 'latex'));
  const failed = copy();
  failed.clipboardData.setData = () => { throw new Error('test'); };
  for (const event of [failed, copy(['text/html']), { ...copy(), type: 'cut' },
    { ...copy(), cancelable: false }, { ...copy(), defaultPrevented: true }]) {
    const before = event.defaultPrevented;
    assert.equal(copyFormula(event, prepared), false);
    assert.deepEqual(event.calls, []);
    assert.equal(event.defaultPrevented, before);
  }
  assert.equal(copyFormula(null, prepared), false);
  assert.equal(copyFormula(copy(), null), false);
});
