import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../src/core/index.js';
import { decodeCommands } from '../../src/clipboard/docs.js';
import { docsFunctions, docsSigns } from '../../src/clipboard/vocabulary.js';
import { prepareFormulaCopy } from '../../src/clipboard/index.js';

function read(spacers, positions = [], warnings = []) {
  const tree = decodeCommands(spacers, new Map(positions), warning => warnings.push(warning));
  const xml = core.serializeFormula(tree, 'omml');
  assert.deepEqual(xml.warnings, []);
  assert.deepEqual(core.parseFormula(xml.text, 'omml').tree, tree);
  return tree;
}

test('Сохранены вариант буквы, регистр, отрицания и направления стрелок', () => {
  for (const [command, letter] of [
    ['\\pi', 'π'], ['\\Pi', 'Π'], ['\\phi', 'ϕ'], ['\\varphi', 'φ'], ['\\epsilon', 'ϵ'], ['\\varepsilon', 'ε'],
    ['\\vartheta', 'ϑ'], ['\\varsigma', 'ς'], ['\\Xi', 'Ξ'], ['\\Rightarrow', '⇒'], ['\\rightarrow', '→'],
    ['\\leftarrow', '←'], ['\\ne', '≠'], ['\\notin', '∉'], ['\\wedge', '∧'], ['\\vee', '∨'], ['\\cdot', '⋅'],
  ]) assert.equal(read('\x1a\x1f\x1e', [[1, command]]).value, letter);
  for (const [name, sign] of docsSigns) assert.equal(read('\x1a\x1f\x1e', [[1, name]]).value, sign);
  for (const name of docsFunctions) assert.equal(read('\x1a\x1f\x1e', [[1, name]]).name.value, name.slice(1));
  for (const unknown of ['\\PI', '\\rightarrowX', '\\Leftarrow', '\\pi1', '\\input', 'pi']) {
    assert.throws(() => decodeCommands('\x1a\x1f\x1e', new Map([[1, unknown]])));
  }
});

test('Команды скобок и акцентов восстанавливают конкретную пару, позицию и знак', () => {
  for (const [key, pair] of [['\\abs', '||'], ['\\rbracelr', '()'], ['\\sbracelr', '[]'], ['\\bracelr', '{}']]) {
    const tree = read('\x1a\x19v-8\x1b\x1e', [[1, key]]);
    assert.equal(tree.type, 'fence');
    assert.equal(tree.left + tree.right, pair);
    assert.deepEqual(prepareFormulaCopy(tree, 'docs', core).warnings, []);
  }
  for (const [name, mark] of [['hat', '\u0302'], ['vec', '\u20d7'], ['dot', '\u0307'], ['ddot', '\u0308'],
    ['tilde', '\u0303'], ['overline', '\u00af'], ['underline', '\u0332']]) {
    const tree = read('\x1a\x19q\x1b\x1e', [[1, '\\' + name]]);
    assert.equal(tree.type, 'accent');
    assert.equal(tree.mark, mark);
    assert.equal(tree.position, name === 'underline' ? 'under' : 'over');
    assert.deepEqual(prepareFormulaCopy(tree, 'docs', core).warnings, []);
  }
});

test('Отсутствующие пределы допустимы только у операторов с необязательными границами', () => {
  for (const [name, glyph] of [['sumab', '∑'], ['prodab', '∏'], ['intab', '∫'], ['ointab', '∮']]) {
    const bare = read('\x1a\x19\x1d\x1by\x1e', [[1, '\\' + name]]);
    assert.equal(bare.children[0].operator, glyph);
    assert.equal(bare.children[0].sub, null);
    assert.equal(bare.children[0].sup, null);
    assert.equal(bare.children[1].value, 'y');
    const lower = read('\x1a\x19h\x1d\x1bz\x1e', [[1, '\\' + name]]).children[0];
    assert.equal(lower.sub.value, 'h');
    assert.equal(lower.sup, null);
    const upper = read('\x1a\x19\x1dm\x1by\x1e', [[1, '\\' + name]]).children[0];
    assert.equal(upper.sub, null);
    assert.equal(upper.sup.value, 'm');
  }
  const limit = read('\x1a\x19v\x1d3\x1bg\x1e', [[1, '\\limab']]).children[0].name;
  assert.equal(limit.base.value, 'lim');
  assert.equal(limit.position, 'limits');
  assert.deepEqual(limit.sub.children.map(n => n.value), ['v', '→', '3']);
  for (const name of ['min', 'max']) {
    assert.equal(read('\x1a\x19\x1bt\x1e', [[1, '\\' + name + 'a']]).children[0].name.value, name);
  }
  for (const name of ['frac', 'rootof', 'limab', 'subscript', 'superscript', 'binomab']) {
    for (const text of ['\x1a\x19\x1d9\x1b\x1e', '\x1a\x19t\x1d\x1b\x1e']) {
      assert.throws(() => decodeCommands(text, new Map([[1, '\\' + name]])));
    }
  }
  for (const name of ['sqrt', 'vec', 'abs', 'text', 'boldsymbol', 'sbracelr']) {
    assert.throws(() => decodeCommands('\x1a\x19\x1b\x1e', new Map([[1, '\\' + name]])));
  }
});

test('Угловые скобки в неравенствах экранируются, текстовые команды остаются ограниченными', () => {
  const relation = read('\x1a8<y,7>v\x1e');
  const xml = core.serializeFormula(relation, 'omml').text;
  assert.ok(xml.includes('&lt;') && xml.includes('&gt;'));
  const text = read('\x1a\x19мин 2\x1b\x1e', [[1, '\\text']]);
  assert.deepEqual(text, { type: 'text', value: 'мин 2' });
  assert.equal(read("\x1ah'(u)\x1e").children[1].value, "'");
  assert.equal(read('\x1a|b+3|\x1e').children.length, 5);
  for (const raw of ['<tag>', 'v<', '<u+5', 'j>', '|y', '(|m)|']) {
    assert.throws(() => decodeCommands('\x1a' + raw + '\x1e', new Map()));
  }
  for (const raw of [' ', '\\input', 'x{y}', '<x>', 'a\x1fb']) {
    assert.throws(() => decodeCommands('\x1a\x19' + raw + '\x1b\x1e', new Map([[1, '\\text']])));
  }
});

test('При копировании в Word предупреждение о ∗ относится только к математическому оператору', () => {
  const copy = source => prepareFormulaCopy(core.parseFormula(source, 'latex').tree, 'word', core);
  assert.match(copy('t\\ast v').warnings.join(' '), /∗ как \*/);
  for (const source of ['t*v', 't\\star v', '\\text{∗}']) {
    assert.doesNotMatch(copy(source).warnings.join(' '), /∗ как \*/);
  }
});

test('Биномиальный коэффициент и жирный символ восстанавливаются с предупреждением', () => {
  const warnings = [];
  const binomial = read('\x1a\x19m\x1dj\x1b\x1e', [[1, '\\binomab']], warnings);
  assert.equal(binomial.body.bar, 'noBar');
  assert.equal(binomial.left + binomial.right, '()');
  assert.match(warnings[0], /биномиальный/);
  const bold = read('\x1a\x19h\x1b\x1e', [[1, '\\boldsymbol']], warnings);
  assert.equal(bold.variant, 'bold-italic');
  assert.match(warnings[1], /жирное/);
  assert.match(prepareFormulaCopy(binomial, 'docs', core).warnings.join(' '), /дробью/);
  assert.match(prepareFormulaCopy(bold, 'docs', core).warnings.join(' '), /жирное/);
});

test('Десятичная точка, пропорции, деление и умножение остаются буквально набранными', () => {
  const tree = read('\x1a4.75q/r+8*z\x1e');
  assert.deepEqual(tree.children.map(node => node.value), ['4.75', 'q', '/', 'r', '+', '8', '*', 'z']);
  assert.equal(tree.children[0].kind, 'number');
  assert.equal(tree.children[2].kind, 'operator');
  assert.doesNotMatch(core.serializeFormula(tree, 'omml').text, /<m:f>/);
  assert.equal(prepareFormulaCopy(tree, 'docs', core).text, '\\(4.75q/r+8*z\\)');
  const ratio = read('\x1ak:3=v:8\x1e');
  assert.equal(prepareFormulaCopy(ratio, 'docs', core).text, '\\(k:3=v:8\\)');
  const decimal = read('\x1a\x192.75\x1dn\x1b\x1e', [[1, '\\frac']]);
  assert.equal(decimal.numerator.value, '2.75');
  assert.equal(read('\x1a\x19км/ч\x1b\x1e', [[1, '\\text']]).value, 'км/ч');
  assert.equal(prepareFormulaCopy(read('\x1a\x19км/ч\x1b\x1e', [[1, '\\text']]), 'docs', core).warnings.length, 0);
  for (const raw of ['n//t', 'http://example', 'm*', '1.3.8', 'q.r']) {
    assert.throws(() => decodeCommands('\x1a' + raw + '\x1e', new Map()));
  }
});

test('Степень требует целого основания. Одна закрывающая скобка не подходит', () => {
  assert.throws(() => decodeCommands('\x1a(k-3\x19)\x1d7\x1b\x1e', new Map([[5, '\\superscript']])));
  const full = read('\x1a\x19\x19k-3\x1b\x1d7\x1b\x1e', [[1, '\\superscript'], [2, '\\rbracelr']]);
  assert.equal(full.base.type, 'fence');
  assert.deepEqual(full, core.parseFormula('(k-3)^7', 'latex').tree);
  const prepared = prepareFormulaCopy(full, 'docs', core);
  assert.equal(prepared.text, '\\(\\left(k-3\\right)^{7}\\)');
  assert.deepEqual(prepared.warnings, []);
});

test('Матрица с пустой ячейкой доступна как видимый исходник LaTeX без скобок автоматического преобразования', () => {
  const source = '\\begin{pmatrix}j&&z\\\\8&6&r\\end{pmatrix}';
  const { tree } = core.parseFormula(source, 'latex');
  const warning = prepareFormulaCopy(tree, 'docs', core).warnings.join(' ');
  assert.match(warning, /сетку/);
  assert.match(warning, /LaTeX/);
  assert.match(warning, /DOCX без преобразования/);
  const visible = prepareFormulaCopy(tree, 'latex', core);
  assert.equal(visible.text, source);
  assert.deepEqual(core.parseFormula(visible.text, 'latex').tree, tree);
});

test('Предупреждения сохраняются для особых форм и неподтверждённых сочетаний разделителей', () => {
  for (const latex of ['\\left[a,b\\right)', '\\left.z\\right|', '\\left\\Vert g\\right\\Vert', '\\iint h',
    '\\text{\\%}', '\\underbrace{q}', '\\mathbb{S}', '\\mathrm{v}', '\\textcolor{red}{q}', '\\lim_{w}v',
    '\\left(\\right)', '\\frac{}{z}', '\\vec{}', 'q^{}', '{}^{w}']) {
    const { tree } = core.parseFormula(latex, 'latex');
    assert.ok(prepareFormulaCopy(tree, 'docs', core).warnings.length > 0, latex);
  }
  for (const latex of ['\\cos\\left(\\pi\\right)', '\\text{кг}', '\\Gamma\\Rightarrow\\Pi',
    '\\lim_{z\\to8}h', '\\sum_{v=3}^{w}v', '\\int_{2}^{9}q\\,dq', '\\oint_{B}g\\,dy']) {
    const { tree } = core.parseFormula(latex, 'latex');
    assert.deepEqual(prepareFormulaCopy(tree, 'docs', core).warnings, [], latex);
  }
  const prime = core.parseFormula("w'(t)", 'latex');
  const copy = prepareFormulaCopy(prime.tree, 'docs', core);
  assert.ok(copy.text.includes("w'"));
  assert.deepEqual(core.parseFormula(copy.text, 'latex').tree, prime.tree);
  const parentheses = read('\x1ag(q+7)\x1e');
  const prepared = prepareFormulaCopy(parentheses, 'docs', core);
  assert.deepEqual(prepared.warnings, []);
  assert.equal(prepared.text, '\\(g\\left(q+7\\right)\\)');
});
