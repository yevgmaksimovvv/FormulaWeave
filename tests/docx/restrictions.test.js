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
const alternate = (first, fallback = '') =>
  `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">` +
  `<mc:Choice Requires="w">${first}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;

for (const strict of [false, true]) {
  test(`скрыта строка таблицы или только название стиля, Strict = ${strict}`, () => {
    const row = pr => `<w:tr>${pr}<w:tc>${p(formula(run('T')))}</w:tc></w:tr>`;
    const table = (id, rows) => `<w:tbl><w:tblPr>${ref('tblStyle', id)}</w:tblPr>${rows}</w:tbl>`;
    const hidden = '<w:trPr><w:hidden/></w:trPr>';
    const visible = '<w:trPr><w:hidden w:val="0"/></w:trPr>';
    const styles = style('Plain', '<w:hidden/>', 'table') + style('HideRows', hidden, 'table') +
      style('Based', ref('basedOn', 'HideRows'), 'table');
    const body = table('Plain', row(hidden) + row('') + row(visible)) +
      table('HideRows', row('') + row(visible)) + table('Based', row(''));
    const doc = openDocx(sample(body, { strict, related: stylesPart(styles) }));
    const hits = doc.search({ symbol: 'T' });
    assert.deepEqual(hits.map(h => h.canReplace), [false, true, true, false, true, false]);
    assert.throws(() => doc.plan(hits.map(target => ({ target, text: 'Z' }))));
    assert.equal(doc.dirty, false);
    doc.apply(doc.plan(hits.filter(h => h.canReplace).map(target => ({ target, text: 'Z' }))));
    const saved = openDocx(doc.exportCopy());
    assert.deepEqual(saved.search({ symbol: 'Z' }).map(h => [h.table, h.row]), [[1, 2], [1, 3], [2, 2]]);
  });

  test(`выбор стиля в альтернативной разметке и повторные свойства элемента управления, Strict = ${strict}`, () => {
    const equation = formula(run('T'));
    const props = value => `<w:sdtPr>${value}</w:sdtPr>`;
    const control = value => p(`<w:sdt>${value}<w:sdtContent>${equation}</w:sdtContent></w:sdt>`);
    const off = ref('lock', 'unlocked'), lock = ref('lock', 'contentLocked');
    const binding = '<d:dataBinding xmlns:d="http://schemas.microsoft.com/office/word/2012/wordml"/>';
    const styleRef = ref('pStyle', 'Hidden');
    const body = [
      p(`<w:pPr>${alternate(styleRef)}</w:pPr>${equation}`),
      p(alternate('', `<w:pPr>${styleRef}</w:pPr>`) + equation),
      control(props(off + lock)), control(props(off) + props(lock)), control(props(binding)),
      control(props(alternate(off, lock))), control(props(off)), p(equation),
    ].join('');
    const doc = openDocx(sample(body, { strict, related: stylesPart(style('Hidden', invisible, 'paragraph')) }));
    const hits = doc.search({ symbol: 'T' });
    assert.deepEqual(hits.map(h => h.canReplace), [false, false, false, false, false, false, true, true]);
    for (const target of hits.slice(0, -2)) {
      assert.equal(target.canReplaceFormula, false);
      assert.throws(() => doc.plan([{ target, text: 'Z' }]));
    }
    doc.apply(doc.plan(hits.slice(-2).map(target => ({ target, text: 'Z' }))));
    assert.equal(openDocx(doc.exportCopy()).search({ symbol: 'T' }).length, 6);
  });

  test(`свойство посередине аргумента не разбивает слово на отдельные знаки, Strict = ${strict}`, () => {
    const ratio = denominator => p(formula(fraction(run('1'), denominator)));
    const broken = ratio(run('T') + '<m:argPr/>' + run('otal'));
    const valid = ratio('<m:argPr/>' + run('T'));
    const source = sample(broken + valid, { strict });
    const doc = openDocx(source);
    for (const query of [{ symbol: 'T' }, { fragment: 'T' }]) {
      const hits = doc.search(query);
      assert.deepEqual(hits.map(h => h.ordinal), [2]);
      const [target] = doc.search({ ...query, includeSkipped: true });
      assert.equal(target.ordinal, 1);
      assert.ok(target.readOnly);
      assert.equal(target.canReplaceFragment, false);
      assert.throws(() => doc.plan([{ target, text: 'Z' }]));
    }
    const [target] = doc.search({ symbol: 'T' });
    doc.apply(doc.plan([{ target, text: 'Z' }]));
    assert.equal(xmlText(doc.exportCopy()), xmlText(source).replace('<m:argPr/>' + run('T'), '<m:argPr/>' + run('Z')));
  });
}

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
