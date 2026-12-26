import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync } from 'fflate';
import * as core from '../../src/core/index.js';
import { fraction as fractionTree, row, style, symbol } from '../../src/core/tree.js';
import { openDocx, applyOmml, planOmml, searchOmml, formulaDocx } from '../../src/docx/index.js';
import { basic, formula, fraction, M, MS, run, sample, xmlText } from './fixtures.js';

test('отдельная формула сохраняет дерево, пустые ячейки и только три части DOCX', () => {
  const tex = String.raw;
  for (const expression of [
    tex`\frac{\sqrt{x+1}}{y-2}`,
    tex`\begin{matrix}q&&r\\2&v&7\end{matrix}`,
    tex`\sum_{k=1}^n k^2`,
    tex`\mathbb{L}+\vec{a}`,
    tex`\text{сила } F_{1}\leq F_{2}`,
  ]) {
    const { tree } = core.parseFormula(expression, 'latex');
    const bytes = formulaDocx(tree);
    assert.deepEqual(Object.keys(unzipSync(bytes)).sort(), ['[Content_Types].xml', '_rels/.rels', 'word/document.xml']);
    const doc = openDocx(bytes);
    assert.equal(doc.objects.length, 1);
    assert.deepEqual(core.parseFormula(doc.objects[0].omml, 'omml').tree, tree);
  }
  assert.throws(() => formulaDocx({ type: 'row', children: [] }), /Введите/);
  assert.throws(() => formulaDocx(core.parseFormula(tex`\frac{x}{}`, 'latex').tree), /знаменатель|аргумент/);
});

test('градус и двойной штрих проходят проверку DOCX, неоднозначный mod останавливает сохранение', () => {
  for (const expression of [String.raw`T=19\degree\mathrm{C}`, String.raw`h\dprime(t)`]) {
    const { tree } = core.parseFormula(expression, 'latex');
    const saved = openDocx(formulaDocx(tree)).objects[0].omml;
    assert.deepEqual(core.parseFormula(saved, 'omml').tree, tree);
  }
  const { tree } = core.parseFormula(String.raw`35\bmod 6=5`, 'latex');
  assert.throws(() => formulaDocx(tree), /оператор mod/);
});

test('экспорт DOCX проверяет структуру и оформление в каждом листе, включая знак сложения', () => {
  const color = '#245BBC';
  const fraction = core.parseFormula(String.raw`\frac{a+b}{c}`, 'latex').tree;
  for (const [variant, rgb] of [['bold', null], [null, color], ['bold', color]]) {
    const leaf = s => style(symbol(s), variant, rgb);
    const tree = style(fraction, variant, rgb);
    const output = openDocx(formulaDocx(tree)).objects[0].omml;
    assert.deepEqual(core.parseFormula(output).tree,
      fractionTree(row(['a', '+', 'b'].map(leaf)), leaf('c')));
  }
  const single = formulaDocx(style(style(symbol('x'), null, color), 'bold'));
  assert.deepEqual(core.parseFormula(openDocx(single).objects[0].omml).tree, style(symbol('x'), 'bold', color));
  for (const input of [
    String.raw`x+\mathbf{a+b}`, String.raw`\textcolor{red}{\sum_{k=1}^n k}`,
    String.raw`\mathbf{\begin{matrix}q&&r\\2&v&7\end{matrix}}`,
  ]) assert.throws(() => formulaDocx(core.parseFormula(input, 'latex').tree), /структура/);
});

for (const strict of [false, true]) {
  test(`поиск по дереву, замена фрагмента и всей формулы, Strict = ${strict}`, () => {
    const input = sample(basic, { strict });
    const doc = openDocx(input);
    const hits = doc.search({ fragment: 'x+1', format: 'ascii', role: 'numerator' });
    assert.equal(hits.length, 1);
    assert.ok(hits[0].fragmentOmml.includes('x+1'));
    assert.equal(doc.search({ symbol: 'x' })[0].canReplaceFragment, false);
    assert.equal(doc.search({ fragment: 'x+1', role: 'denominator' }).length, 0);
    const omml = formula(fraction(run('a'), run('b')));
    const first = doc.plan([{ target: hits[0], scope: 'fragment', omml }]);
    assert.match(first.changes[0].before.mathml, /<mfrac><mrow><mi>x<\/mi><mo>\+<\/mo><mn>1<\/mn><\/mrow><mi>y<\/mi>/);
    assert.match(first.changes[0].after.mathml, /<mfrac><mfrac><mi>a<\/mi><mi>b<\/mi>/);
    doc.apply(first);
    const copy = doc.exportCopy();
    assert.equal(xmlText(copy).includes(strict ? M : MS), false);
    const reopened = openDocx(copy);
    assert.equal(reopened.search({ fragment: omml, format: 'omml' }).length, 1);
    assert.equal(reopened.search({ symbol: 'y', role: 'denominator' }).length, 1);
    const target = doc.search({ kind: 'formula' })[0];
    doc.apply(doc.plan([{ target, scope: 'formula', omml: formula(run('c')) }]));
    assert.equal(doc.search({ kind: 'formula' })[0].text, 'c');
    assert.equal(doc.search({ shape: 'fraction' }).length, 0);
    doc.undo();
    assert.equal(xmlText(doc.exportCopy()), xmlText(copy));
    doc.undo();
    assert.equal(xmlText(doc.exportCopy()), xmlText(input));
    doc.redo();
    doc.redo();
    assert.equal(doc.search({ symbol: 'c' }).length, 1);
  });
}

test('две независимые замены одной формулы и пересечение с заменой целиком', () => {
  const omml = formula(fraction(run('x'), run('y')));
  const target = searchOmml(omml, { symbol: 'x' })[0];
  const y = searchOmml(omml, { symbol: 'y' })[0];
  const edit = { target, scope: 'fragment', omml: formula(run('z')) };
  const changeY = { target: y, text: 'a' };
  const plan = planOmml(omml, [edit, changeY]);
  assert.equal(plan.total, 2);
  assert.equal(plan.changes.length, 1);
  const updated = applyOmml(omml, plan);
  assert.equal(searchOmml(updated, { role: 'numerator' })[0].matched, 'z');
  assert.equal(searchOmml(updated, { role: 'denominator' })[0].matched, 'a');
  assert.throws(() => planOmml(omml, [{ ...edit, scope: 'formula' }, changeY]), /пересекаются/);
});

test('неизвестная разметка, неполное преобразование и отсутствие редактора не разрешают замену', () => {
  const source = sample();
  const doc = openDocx(source);
  const target = doc.search()[0];
  for (const omml of [
    formula(''), formula('<m:r><m:t/><m:unrecognized/></m:r>'), '<foreign/>',
    formula(`<m:r><m:t>x</m:t><foreign/></m:r>`), '<!DOCTYPE d>' + formula(run('z')),
  ]) assert.throws(() => doc.plan([{ target, scope: 'formula', omml }]));
  const lossy = openDocx(source, {
    ...core,
    serializeFormula(tree, format) {
      return { ...core.serializeFormula(tree, format), warnings: ['Теряется структура.'] };
    },
  });
  const edit = { target: lossy.search()[0], scope: 'formula', omml: formula(run('z')) };
  assert.equal(edit.target.canReplaceFormula, false);
  assert.throws(() => lossy.plan([edit]), /потеря структуры/i);
  const alone = openDocx(source, null);
  assert.equal(alone.search()[0].canReplaceFormula, false);
  assert.throws(() => alone.search({ fragment: 'x' }), /редактор/);
  assert.equal(doc.dirty, false);
});
