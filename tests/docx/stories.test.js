import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, unzipSync } from 'fflate';
import { openDocx } from '../../src/docx/index.js';
import { basic, formula, main, p, run, sample, xmlText } from './fixtures.js';

const letter = formula(run('x'));
const storyContent = p(letter);
const related = [
  ['header', 'hdr', storyContent, 'layout/top.xml'],
  ['footer', 'ftr', storyContent, 'layout/bottom.xml'],
  ['footnotes', 'footnotes', `<w:footnote w:id="7">${storyContent}</w:footnote>`],
  ['endnotes', 'endnotes', `<w:endnote w:id="4">${storyContent}</w:endnote>`],
  ['comments', 'comments', `<w:comment w:id="3">${storyContent}</w:comment>`],
];

for (const strict of [false, true]) {
  test(`поиск по связям и точечные правки в пяти дополнительных частях, Strict = ${strict}`, () => {
    const doc = sample(basic, { related, strict });
    const session = openDocx(doc);
    assert.deepEqual(session.search({ symbol: 'x' }).map(h => h.story),
      ['main', 'header', 'footer', 'footnote', 'endnote', 'comment']);
    assert.equal(session.search({ story: 'footnote', note: 7 })[0].part, 'word/footnotes.xml');
    const before = unzipSync(doc);
    const hits = session.search({ symbol: 'x' }).filter(h => h.story !== 'main');
    const plan = session.plan(hits.map((target, i) => ({ target, text: String(i + 1) })));
    session.apply(plan);
    const copy = session.exportCopy();
    const after = unzipSync(copy);
    hits.forEach(({ part }, i) => { before[part] = strToU8(xmlText(doc, part).replace('>x<', `>${i + 1}<`)); });
    assert.deepEqual(after, before);
    assert.equal(openDocx(copy).search({ symbol: 'x' })[0].part, main);
    session.undo();
    assert.deepEqual(unzipSync(session.exportCopy()), unzipSync(doc));
  });
}

test('отдельно видны рисунки, OLE, надпись, обычные поля и поля из нескольких фрагментов', () => {
  const visual = p('<w:r><w:drawing/></w:r><w:r><w:object><w:pict/></w:object></w:r>');
  const box = p(`<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox>` +
    `<w:txbxContent>${storyContent}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`);
  const marker = type => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  const instruction = value => `<w:r><w:instrText>${value}</w:instrText></w:r>`;
  const seq = p(letter + marker('begin') + instruction(' SE') + instruction('Q Formula ') +
    marker('separate') + '<w:r><w:t>42</w:t></w:r>' + marker('end'));
  const ref = p('<w:fldSimple w:instr=" PAGEREF Source "><w:r><w:t>2</w:t></w:r></w:fldSimple>');
  const nested = p(marker('begin') + instruction(' REF Source ') + marker('separate')) +
    storyContent + p(marker('end'));
  const doc = sample(visual + box + seq + ref + nested);
  const session = openDocx(doc);
  assert.equal(session.readOnly, '');
  assert.equal(session.search({ kind: 'picture' }).length, 1);
  assert.equal(session.search({ kind: 'ole' }).length, 1);
  assert.equal(session.search({ place: 'textbox' }).length, 1);
  assert.equal(session.search({ number: 42 })[0].text, 'x');
  assert.deepEqual(session.search({ kind: 'field' }).map(x => x.field), ['SEQ', 'PAGEREF', 'REF']);
  const hits = session.search({ symbol: 'x' });
  assert.deepEqual(hits.map(x => x.canReplace), [true, true, false]);
  assert.match(hits[2].readOnly, /поле/);
  assert.throws(() => session.plan(hits.map(target => ({ target, text: 'z' }))), /поле/);
  session.apply(session.plan([{ target: hits[1], text: 'z' }]));
  assert.equal(xmlText(session.exportCopy()), xmlText(doc).replace(seq, seq.replace('>x<', '>z<')));
});

test('правка закрытых диапазонов, скрытых фрагментов и неизвестной структуры недоступна', () => {
  const variants = [
    `<w:ins>${letter}</w:ins>`,
    `<w:del>${letter}</w:del>`,
    `<w:permStart w:id="7"/>${letter}<w:permEnd w:id="7"/>`,
    `<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${letter}</w:sdtContent></w:sdt>`,
    `<w:fldSimple w:instr=" REF Source ">${letter}</w:fldSimple>`,
    formula(`<m:phant><m:e>${run('x')}</m:e></m:phant>`),
    formula(`<m:f><m:num>${run('x')}</m:num></m:f>`),
    formula('<m:r><m:rPr><m:nor/></m:rPr><m:t>x</m:t></m:r>'),
    formula(`<alien xmlns="urn:formula-extension">${run('x')}</alien>`),
    `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">` +
      `<mc:Choice Requires="m">${letter}</mc:Choice><mc:Fallback>${letter}</mc:Fallback></mc:AlternateContent>`,
  ];
  const session = openDocx(sample(variants.map(p).join('') + storyContent));
  const hits = session.search({ symbol: 'x' });
  assert.equal(hits.length, variants.length + 1);
  for (const target of hits.slice(0, -1)) {
    assert.ok(target.readOnly);
    assert.throws(() => session.plan([{ target, text: 'y' }]));
  }
  assert.equal(hits.at(-1).canReplace, true);
});

test('исправления, защита, активные поля, подписи и макросы запрещают запись', () => {
  const settings = content => sample(basic, { related: [['settings', 'settings', content, 'config.xml']] });
  for (const input of [
    settings('<w:trackRevisions/>'),
    settings('<w:documentProtection w:edit="readOnly" w:enforcement="1"/>'),
    settings('<w:writeProtection/>'),
    sample(basic + p('<w:r><w:fldChar w:fldCharType="begin"/></w:r>')),
    sample(basic + p('<w:fldSimple w:instr=" DDEAUTO "/>')),
    sample(basic, { extra: { '_xmlsignatures/sig1.xml': strToU8('<signature/>') } }),
    sample(basic, { extra: { 'word/vbaProject.bin': Uint8Array.of(1, 2) } }),
  ]) {
    const session = openDocx(input);
    assert.ok(session.readOnly);
    const target = session.search({ symbol: 'x' })[0];
    assert.equal(target.canReplace, false);
    assert.throws(() => session.plan([{ target, text: 'y' }]));
    assert.throws(() => session.exportCopy());
  }
  assert.equal(openDocx(settings('<w:trackRevisions w:val="0"/><w:documentProtection w:enforcement="false"/>')).readOnly, '');
});

test('гиперссылка остаётся данными, внешнее содержимое открывается только на чтение', () => {
  const external = type => `<Relationship Id="far" TargetMode="External" Target="https://example.invalid/path"
    Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}"/>`;
  const input = sample(basic, { rels: external('hyperlink') });
  const session = openDocx(input);
  assert.match(session.warnings.join(' '), /гиперссылки/);
  assert.equal(session.readOnly, '');
  assert.deepEqual(unzipSync(session.exportCopy()), unzipSync(input));
  assert.match(openDocx(sample(basic, { rels: external('image') })).readOnly, /внешнее/);
  assert.throws(() => openDocx(sample(basic, { rels: external('officeDocument') })), /Внешняя/);
});
