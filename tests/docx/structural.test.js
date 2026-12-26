import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { openDocx, applyOmml, planOmml, searchOmml } from '../../src/docx/index.js';
import { basic, formula, fraction, M, MS, run, sample, xmlText } from './fixtures.js';

// A deliberately tiny adapter to test the dependency boundary without importing
// the application, the browser or a second formula converter.
const adapter = {
  parseFormula(source, format) {
    if (format !== 'omml') return { tree: { type: 'symbol', value: source }, warnings: [] };
    const root = new DOMParser().parseFromString(source, 'application/xml').documentElement;
    function parse(node) {
      if (node.localName === 'r') return { type: 'symbol', value: node.textContent };
      if (node.localName === 'f') return {
        type: 'fraction', numerator: parse(node.children[0]), denominator: parse(node.children[1]),
      };
      if (node.children.length !== 1) throw new Error('Вне области тестового адаптера.');
      return parse(node.children[0]);
    }
    return { tree: parse(root), warnings: [] };
  },
  serializeFormula(tree, format) {
    const native = format === 'omml';
    function emit(node) {
      if (node.type === 'symbol') return native ? run(node.value) : `<mi>${node.value}</mi>`;
      const a = emit(node.numerator);
      const b = emit(node.denominator);
      return native ? fraction(a, b) : `<mfrac>${a}${b}</mfrac>`;
    }
    const value = emit(tree);
    return { text: native ? formula(value) : `<math xmlns="http://www.w3.org/1998/Math/MathML">${value}</math>`,
      warnings: [] };
  },
};

for (const strict of [false, true]) {
  test(`поиск по дереву, замена фрагмента и всей формулы, Strict = ${strict}`, () => {
    const input = sample(basic, { strict });
    const doc = openDocx(input, adapter);
    const hits = doc.search({ fragment: 'x+1', format: 'ascii', role: 'numerator' });
    assert.equal(hits.length, 1);
    assert.ok(hits[0].fragmentOmml.includes('x+1'));
    assert.equal(doc.search({ symbol: 'x' })[0].canReplaceFragment, false);
    assert.equal(doc.search({ fragment: 'x+1', role: 'denominator' }).length, 0);
    const omml = formula(fraction(run('a'), run('b')));
    const first = doc.plan([{ target: hits[0], scope: 'fragment', omml }]);
    assert.match(first.changes[0].before.mathml, /<mfrac><mi>x\+1<\/mi><mi>y<\/mi><\/mfrac>/);
    assert.match(first.changes[0].after.mathml, /<mfrac><mfrac><mi>a<\/mi><mi>b<\/mi>/);
    doc.apply(first);
    const copy = doc.exportCopy();
    assert.equal(xmlText(copy).includes(strict ? M : MS), false);
    const reopened = openDocx(copy, adapter);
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
  const target = searchOmml(omml, { symbol: 'x' }, adapter)[0];
  const y = searchOmml(omml, { symbol: 'y' }, adapter)[0];
  const edit = { target, scope: 'fragment', omml: formula(run('z')) };
  const changeY = { target: y, text: 'a' };
  const plan = planOmml(omml, [edit, changeY], adapter);
  assert.equal(plan.total, 2);
  assert.equal(plan.changes.length, 1);
  const updated = applyOmml(omml, plan);
  assert.equal(searchOmml(updated, { role: 'numerator' })[0].matched, 'z');
  assert.equal(searchOmml(updated, { role: 'denominator' })[0].matched, 'a');
  assert.throws(() => planOmml(omml, [{ ...edit, scope: 'formula' }, changeY], adapter), /пересекаются/);
});

test('неизвестная разметка, неполное преобразование и отсутствие редактора не разрешают замену', () => {
  const source = sample();
  const doc = openDocx(source, adapter);
  const target = doc.search()[0];
  for (const omml of [
    formula(''), formula('<m:r><m:t/><m:unrecognized/></m:r>'), '<foreign/>',
    formula(`<m:r><m:t>x</m:t><foreign/></m:r>`), '<!DOCTYPE d>' + formula(run('z')),
  ]) assert.throws(() => doc.plan([{ target, scope: 'formula', omml }]));
  const lossy = openDocx(source, {
    ...adapter,
    serializeFormula(tree, format) {
      return { ...adapter.serializeFormula(tree, format), warnings: ['Теряется структура.'] };
    },
  });
  const edit = { target: lossy.search()[0], scope: 'formula', omml: formula(run('z')) };
  assert.throws(() => lossy.plan([edit]), /потерях/);
  const alone = openDocx(source);
  assert.equal(alone.search()[0].canReplaceFormula, false);
  assert.throws(() => alone.search({ fragment: 'x' }), /редактор/);
  assert.equal(doc.dirty, false);
});
