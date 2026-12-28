import test from 'node:test';
import assert from 'node:assert/strict';
import { openDocx } from '../../src/docx/index.js';
import { formula, links, p, run, sample, W, xmlText } from './fixtures.js';

const color = '#2855A5';
const query = { style: color, kind: 'formula' };
const edit = target => ({ scope: 'style', target, color });
const old = '<w:color w:val="993311"/>';
const props = '<w:rPr><w:b/>' + old + '<w:sz w:val="24"/></w:rPr>';
const styled = (text, sty) => '<m:r><m:rPr><m:sty m:val="' + sty +
  '"/></m:rPr>' + props + '<m:t>' + text + '</m:t></m:r>';
const x = styled('x', 'i');
const ctrl = '<m:ctrlPr>' + props + '</m:ctrlPr>';
const six = [
  styled('v', 'bi'),
  x,
  '<m:sSub><m:e>' + x + '</m:e><m:sub>' + styled('i', 'i') + '</m:sub></m:sSub>',
  styled('kg', 'p'),
  '<m:rad><m:radPr><m:degHide m:val="1"/>' + ctrl +
    '</m:radPr><m:deg/><m:e>' + x + '</m:e></m:rad>',
  '<m:m><m:mr><m:e>' + x + '</m:e><m:e>' + styled('y', 'i') + '</m:e></m:mr></m:m>',
];
const field = instr => '<w:fldSimple w:instr="' + instr +
  '"><w:r><w:t>7</w:t></w:r></w:fldSimple>';

test('style preview and selected formulas survive export, undo and redo', () => {
  const selected = six.map((content, i) => p(formula(content) + (i ? '' :
    '<w:bookmarkStart w:id="1" w:name="Eq7"/>' + field('SEQ Equation') +
    '<w:bookmarkEnd w:id="1"/>'))).join('');
  const untouched = p(formula(x)) + p(field('REF Eq7'));
  const input = sample(selected + untouched);
  const doc = openDocx(input);
  const hits = doc.search(query);
  assert.equal(hits.length, 7);
  assert.equal(hits[0].number, '7');
  for (const hit of hits) {
    assert.ok(!hit.style.reason, hit.style.reason);
    assert.equal(hit.style.after, color);
    assert.notEqual(hit.style.before, color);
  }
  const plan = doc.plan(hits.slice(0, 6).map(edit));
  assert.equal(plan.changes.length, 6);
  for (const { objectId, before, after } of plan.changes) {
    const hit = hits.find(h => h.objectId === objectId);
    assert.equal(before.color, hit.style.before);
    assert.equal(after.color, color);
  }
  assert.equal(doc.dirty, false);
  doc.apply(plan);
  const copy = doc.exportCopy();
  const expected = selected.replaceAll('993311', '2855A5') + untouched;
  assert.equal(xmlText(copy), xmlText(input).replace(selected + untouched, expected));
  assert.equal(xmlText(copy, links), xmlText(input, links));
  const reopened = openDocx(copy);
  assert.equal(reopened.search(query)[0].number, '7');
  assert.deepEqual(reopened.search(query).filter(h => !h.style.reason).map(h => h.ordinal), [7]);
  assert.throws(() => reopened.plan([edit(reopened.search(query)[0])]));
  doc.undo();
  assert.equal(doc.dirty, false);
  assert.equal(xmlText(doc.exportCopy()), xmlText(input));
  assert.throws(() => doc.plan([edit(hits[0])]));
  doc.redo();
  assert.equal(xmlText(doc.exportCopy()), xmlText(copy));
});

test('style targets bind document, mode and preview color', () => {
  const input = sample(p(formula(run('x'))) + p(formula(run('y'))));
  const doc = openDocx(input);
  const [hit] = doc.search(query);
  const [symbol] = doc.search({ symbol: 'y' });
  const action = edit(hit);
  for (const edits of [
    [edit({ ...hit })], [edit(openDocx(input).search(query)[0])],
    [edit(symbol)], [{ ...action, color: '#123456' }],
    [{ ...action, text: 'z' }], [{ ...action, omml: formula(run('z')) }],
    [action, { target: symbol, text: 'z' }], [action, action],
  ]) assert.throws(() => doc.plan(edits));
  assert.equal(doc.revision, 0);
});

test('themed or duplicate colors, field contents and protection fail closed', () => {
  for (const input of [
    sample(p(formula(x.replace(old, '<w:color w:val="993311" w:themeColor="accent1"/>')))),
    sample(p(formula(x.replace(old, old + old)))),
    sample(p('<w:fldSimple w:instr="REF Eq7">' + formula(x) + '</w:fldSimple>')),
    sample(p(formula(x)), { related: [
      ['settings', 'settings', '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>'],
    ] }),
  ]) {
    const doc = openDocx(input);
    const [hit] = doc.search(query);
    assert.ok(hit.style.reason);
    assert.throws(() => doc.plan([edit(hit)]));
    assert.equal(doc.dirty, false);
  }
});

test('Strict DOCX adds missing color without introducing Transitional Word XML', () => {
  const input = sample(p(formula(run('a') + run('b'))), { strict: true });
  const doc = openDocx(input);
  doc.apply(doc.plan(doc.search(query).map(edit)));
  const copy = doc.exportCopy();
  assert.ok(!xmlText(copy).includes(W));
  assert.equal(xmlText(copy).split('2855A5').length, 3);
  const [hit] = openDocx(copy).search({ style: '#123456' });
  assert.equal(hit.style.before, color);
  assert.ok(!hit.style.reason, hit.style.reason);
  doc.undo();
  assert.equal(xmlText(doc.exportCopy()), xmlText(input));
});

test('Несколько цветов или стиль символов нельзя затереть прямым вызовом plan', () => {
  for (const content of [x + run('x'), x + x.replace('993311', 'AA7711'),
    x.replace('<w:b/>', '<w:rStyle w:val="Important"/>')]) {
    const doc = openDocx(sample(p(formula(content))));
    const [hit] = doc.search(query);
    assert.ok(hit.style.reason);
    assert.throws(() => doc.plan([edit(hit)]));
    assert.equal(doc.dirty, false);
  }
});

test('У знака без прямого цвета не появляется отдельная заливка', () => {
  for (const empty of ['<m:ctrlPr/>', '<m:ctrlPr><w:rPr/></m:ctrlPr>']) {
    const input = sample(p(formula(six[4].replace(ctrl, empty))));
    const doc = openDocx(input);
    const [hit] = doc.search({ style: '#993311' });
    assert.match(hit.style.reason, /совпадает/);
    doc.apply(doc.plan(doc.search(query).map(edit)));
    assert.equal(xmlText(doc.exportCopy()), xmlText(input).replaceAll('993311', '2855A5'));
  }
});

test('Определённый в документе стиль символов сохраняет свой цвет', () => {
  const title = '<w:style w:type="character" w:styleId="Important"><w:rPr>' + old + '</w:rPr></w:style>';
  const content = x.replace(props, '<w:rPr><w:rStyle w:val="Important"/></w:rPr>');
  const doc = openDocx(sample(p(formula(content)), { related: [['styles', 'styles', title]] }));
  const [hit] = doc.search(query);
  assert.match(hit.style.reason, /стилем символов/);
  assert.throws(() => doc.plan([edit(hit)]));
});
