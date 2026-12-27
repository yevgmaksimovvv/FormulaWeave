import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFormula, DOCS_MIME, installClipboard, prepareFormulaCopy } from '../../src/clipboard/index.js';
import * as actualCore from '../../src/core/index.js';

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

test('Цель Word меняет только корневой display и не предупреждает о несуществующих потерях', () => {
  const xml = '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>r</mi></math>';
  const prepared = prepareFormulaCopy(tree, 'word', serializer(xml, 'mathml'));
  assert.equal(prepared.format, 'mathml');
  const expected = xml.replace('><mi>', ' display="inline"><mi>');
  assert.equal(prepared.text, expected);
  assert.deepEqual(prepared.warnings, []);
  assert.match(prepared.hint, /надстройку/);
  const event = copy();
  assert.equal(copyFormula(event, prepared), true);
  assert.deepEqual(event.calls, [['text/plain', expected]]);
  const nested = '<math display="block"><mtext>display="block"</mtext></math>';
  assert.equal(prepareFormulaCopy(tree, 'word', serializer(nested, 'mathml')).text,
    '<math display="inline"><mtext>display="block"</mtext></math>');
  assert.throws(() => prepareFormulaCopy(tree, 'word', serializer('<other/>', 'mathml')));
});

test('Редактор получает два провайдера, обычная дробь не требует подтверждения', () => {
  const editor = { setPasteReader(fn) { this.read = fn; }, setCopyProvider(fn) { this.copy = fn; } };
  installClipboard(editor);
  const formula = actualCore.parseFormula('\\frac{\\sqrt{r+4}}{t-6}', 'latex').tree;
  const docs = editor.copy(formula, 'docs');
  assert.deepEqual(docs.warnings, []);
  assert.ok(docs.hint);
  assert.equal(docs.text, '\\(\\frac{\\sqrt{r+4}}{t-6}\\)');
  const word = editor.copy(formula, 'word');
  assert.deepEqual(word.warnings, []);
  assert.ok(word.text.includes('display="inline"'));
  assert.deepEqual(actualCore.parseFormula(word.text, 'mathml').tree, formula);
  assert.ok(editor.copy(formula, 'mathml').text.includes('display="block"'));
  assert.equal(editor.read({ types: ['text/plain'] }), null);
  assert.throws(() => editor.read({ types: [DOCS_MIME], getData: () => 'bad' }));
  for (const [source, warning] of [['\\mathbf{r}', /жирн/], ['\\overline{r}', /знака/]]) {
    const styled = actualCore.parseFormula(source, 'latex').tree;
    assert.match(editor.copy(styled, 'word').warnings.join(' '), warning);
  }
});

test('Чистые форматы используют собственный сериализатор ядра без оболочки', () => {
  for (const format of ['latex', 'unicodemath', 'ascii', 'omml', 'mathml']) {
    const actual = prepareFormulaCopy(tree, format, serializer('r', format, ['Проверка']));
    const { outcome, ...record } = actual;
    assert.deepEqual(record, { text: 'r', format, target: format, warnings: ['Проверка'] });
    assert.equal(outcome.expected.kind, 'text');
    assert.equal(outcome.receiver, null);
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
