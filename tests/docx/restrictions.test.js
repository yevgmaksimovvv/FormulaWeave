import assert from 'node:assert/strict';
import test from 'node:test';
import { openDocx, searchOmml, planOmml, applyOmml } from '../../src/docx/index.js';
import { convertFormula } from '../../src/core/index.js';
import { formula, fraction, p, run, sample, xmlText, W } from './fixtures.js';

test('у символа и выражения общие границы слова, числа и составного знака', () => {
  for (const [parts, query] of [
    [['T', 'otal'], 'T'], [['To', 't', 'al'], 't'], [['Tot', 'al'], 'al'],
    [['1', '23'], '1'], [['1', '23'], '23'], [['12', '3'], '3'],
    [['3', '.', '14'], '3'], [['3.', '14'], '14'], [['1', ',', '5'], '5'],
    [['1', '', ',', '', '5'], '1'], [['=', '&#x338;'], '='], [['A', '\u0301'], 'A'],
  ]) {
    const source = formula(parts.map(run).join('\n'));
    const filters = [{ fragment: query }];
    if ([...query].length === 1) filters.push({ symbol: query });
    for (const filter of filters) {
      assert.equal(searchOmml(source, filter).length, 0, JSON.stringify([parts, filter]));
      const skipped = searchOmml(source, { ...filter, includeSkipped: true });
      assert.equal(skipped.length, 1, JSON.stringify([parts, filter]));
      const [target] = skipped;
      assert.match(target.readOnly, /Часть/);
      assert.equal(target.canReplace, false);
      assert.equal(target.canReplaceFragment, false);
      assert.throws(() => planOmml(source, [{ target, scope: 'fragment', omml: formula(run('Z')) }]), /Часть/);
    }
  }
  for (const [value, symbol] of [['3.14', '3'], ['1,5', '5'], ['≠', '='], ['𝑥\u0301', '𝑥']]) {
    const source = formula(run(value));
    assert.equal(searchOmml(source, { symbol }).length, 0);
    assert.equal(searchOmml(source, { symbol, includeSkipped: true })[0].canReplace, false);
  }
});

test('безопасные отдельные символы остаются доступны за границей выражения', () => {
  const full = formula(run('T') + run('otal+') + run('T') + run('+') + fraction(run('3'), run('1')));
  assert.equal(searchOmml(full, { symbol: 'T' }).length, 1);
  const hits = searchOmml(full, { fragment: 'T' });
  assert.equal(hits.length, 1);
  const target = hits[0];
  const plan = planOmml(full, [{ target, omml: formula(run('Z')), scope: 'fragment' }]);
  assert.equal(searchOmml(applyOmml(full, plan))[0].text, 'Total+Z+31');
  assert.equal(searchOmml(full, { symbol: '3', role: 'numerator' }).length, 1);
});

const ref = (name, value) => `<w:${name} w:val="${value}"/>`;
const style = (id, body, type = 'character') => `<w:style w:type="${type}" w:styleId="${id}">${body}</w:style>`;
const invisible = '<w:rPr><w:vanish/></w:rPr>';
const styled = id => `<m:r><w:rPr>${ref('rStyle', id)}</w:rPr><m:t>T</m:t></m:r>`;
const stylesPart = styles => [['styles', 'styles', styles, 'layout/custom.xml']];

for (const strict of [false, true]) {
  test(`скрытые и неоднозначные стили запрещают только затронутые правки, Strict = ${strict}`, () => {
    const styles = [
      style('Hidden', invisible),
      style('Inherited', ref('basedOn', 'Hidden')),
      style('Linked', ref('link', 'Para')),
      style('Para', ref('link', 'Linked') + invisible, 'paragraph'),
      style('CycleA', ref('basedOn', 'CycleB')), style('CycleB', ref('basedOn', 'CycleA')),
      style('Duplicate', ''), style('Duplicate', ''),
      style('Visible', '<w:rPr><w:vanish w:val="0"/></w:rPr>' + ref('link', 'Normal')),
      style('Normal', ref('link', 'Visible'), 'paragraph'),
    ].join('');
    const paragraphs = ['Hidden', 'Inherited', 'Linked', 'CycleA', 'Unknown', 'Duplicate', 'Visible']
      .map(id => p(formula(styled(id))));
    const hiddenParagraph = p(`<w:pPr>${ref('pStyle', 'Para')}</w:pPr>${formula(run('T'))}`);
    const input = sample(hiddenParagraph + paragraphs.join(''), { related: stylesPart(styles), strict });
    const doc = openDocx(input);
    const hits = doc.search({ symbol: 'T' });
    assert.equal(hits.length, 8);
    assert.deepEqual(hits.map(hit => hit.canReplace), [false, false, false, false, false, false, false, true]);
    for (const target of hits.slice(0, -1)) {
      assert.match(target.readOnly, /стил/i);
      assert.equal(target.canReplaceFormula, false);
      assert.throws(() => doc.plan([{ target, text: 'τ' }]), /стил/i);
    }
    const last = hits.at(-1);
    assert.throws(() => doc.plan([{ target: last, text: 'τ' }, { target: hits[0], text: 'τ' }]), /стил/i);
    assert.equal(doc.dirty, false);
    doc.apply(doc.plan([{ target: last, text: 'τ' }]));
    const text = xmlText(input);
    const index = text.lastIndexOf('>T<');
    assert.equal(xmlText(doc.exportCopy()), text.slice(0, index) + '>τ<' + text.slice(index + 3));
  });
}

test('скрытые свойства по умолчанию, стиль окружающего текста и неразрешимая ссылка', () => {
  const main = p(formula(run('T')));
  for (const styles of [
    `<w:docDefaults><w:rPrDefault>${invisible}</w:rPrDefault></w:docDefaults>`,
    `<w:style w:type="character" w:styleId="Default" w:default="1">${invisible}</w:style>`,
  ]) {
    const input = sample(main, { related: stylesPart(styles) });
    assert.equal(openDocx(input).search({ symbol: 'T' })[0].canReplace, false);
  }
  const body = p(`<w:r><w:rPr>${ref('rStyle', 'Hide')}</w:rPr>${formula(run('T'))}</w:r>`);
  const session = openDocx(sample(body, { related: stylesPart(style('Hide', invisible)) }));
  assert.equal(session.search({ symbol: 'T' })[0].canReplace, false);
  const standalone = formula(styled('Missing')).replace('<m:oMath ', `<m:oMath xmlns:w="${W}" `);
  assert.equal(searchOmml(standalone, { symbol: 'T' })[0].canReplace, false);
});

test('полная замена проверяет исходную группировку и разделители до редактирования', () => {
  const box = `<m:box><m:e>${run('a')}</m:e></m:box>`;
  const separated = `<m:d><m:dPr><m:sepChr m:val=";"/></m:dPr><m:e>${run('a')}</m:e><m:e>${run('b')}</m:e></m:d>`;
  for (const [original, shape] of [[box, 'enclosure'], [separated, 'fence']]) {
    const input = sample(p(formula(original + run('+y'))));
    const session = openDocx(input);
    const [target] = session.search({ symbol: 'y' });
    assert.equal(target.canReplace, true);
    assert.equal(target.canReplaceFormula, false);
    const normalized = convertFormula(target.omml, 'omml', 'omml').text.replace('>y<', '>z<');
    assert.throws(() => session.plan([{ target, scope: 'formula', omml: normalized }]), /структуры/);
    const [part] = session.search({ shape });
    assert.equal(part.canReplaceFragment, false);
    assert.throws(() => session.plan([{ target: part, scope: 'fragment', omml: formula(run('b')) }]), /структуры/);
    session.apply(session.plan([{ target, text: 'z' }]));
    assert.equal(xmlText(session.exportCopy()), xmlText(input).replace('+y', '+z'));
    session.undo();
    assert.equal(xmlText(session.exportCopy()), xmlText(input));
    const [safe] = session.search({ fragment: '+y' });
    assert.equal(safe.canReplaceFragment, true);
    session.apply(session.plan([{ target: safe, scope: 'fragment', omml: formula(run('+z')) }]));
    assert.ok(xmlText(session.exportCopy()).includes(original));
  }
});

test('разбиение одного m:e на два при повторной записи блокирует полную замену', () => {
  const source = formula(`<m:d><m:e>${run('a∣b')}</m:e></m:d>${run('+y')}`);
  const output = convertFormula(source, 'omml', 'omml');
  assert.equal((output.text.match(/<m:e>/g) ?? []).length, 2);
  assert.equal(searchOmml(source)[0].canReplaceFormula, false);
  assert.equal(searchOmml(source, { symbol: 'y' })[0].canReplace, true);
});
