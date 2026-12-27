import { parseFormula, serializeFormula } from '../core/index.js';
import { inspectTree } from '../core/inspection.js';
import { check, packVerified } from './archive.js';
import { inventory } from './inventory.js';
import { CONTENT, MIME, OFFICE, REL, readPackage } from './package.js';
import { escapeText, M, W } from './xml.js';

const text = value => `<w:r><w:t xml:space="preserve">${escapeText(value)}</w:t></w:r>`;
const run = value => `<m:r><m:t>${escapeText(value)}</m:t></m:r>`;
const ratio = (a, b) => `<m:f><m:num>${a}</m:num><m:den>${b}</m:den></m:f>`;
const sub = (a, b) => `<m:sSub><m:e>${run(a)}</m:e><m:sub>${run(b)}</m:sub></m:sSub>`;
const heading = `<w:p><w:pPr><w:keepNext/><w:spacing w:before="240"/><w:outlineLvl w:val="0"/></w:pPr>
<w:r><w:rPr><w:b/><w:sz w:val="30"/></w:rPr><w:t>Расчёт</w:t></w:r></w:p>`;

function numbered(number, expression) {
  const field = `<w:fldSimple w:instr=" SEQ Formula ">${text(String(number))}</w:fldSimple>`;
  const label = number === 1 ?
    `<w:bookmarkStart w:id="1" w:name="CycleRate"/>${field}<w:bookmarkEnd w:id="1"/>` : field;
  return `<w:p><m:oMath>${expression}</m:oMath>${text('    (')}${label}${text(')')}</w:p>`;
}

function makeDocument(body) {
  const types = `<Types xmlns="${CONTENT}">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Override PartName="/word/document.xml" ContentType="${MIME}document.main+xml"/>
</Types>`;
  const relations = `<Relationships xmlns="${REL}">
<Relationship Id="rId1" Type="${OFFICE}officeDocument" Target="word/document.xml"/>
</Relationships>`;
  const document = `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body>
${body}
<w:sectPr/></w:body></w:document>`;
  const encode = value => new TextEncoder().encode(value);
  return packVerified(new Map([
    ['[Content_Types].xml', encode(types)], ['_rels/.rels', encode(relations)],
    ['word/document.xml', encode(document)],
  ]));
}

export function checkedOMML(tree) {
  const output = serializeFormula(tree, 'omml');
  check(!output.warnings.length, output.warnings.join(' '));
  const { missing } = inspectTree(tree, true);
  check(!missing.length, missing[0]);
  return output.text;
}

export function formulaDocx(tree) {
  const omml = checkedOMML(tree);
  const { bytes, checked } = makeDocument(`<w:p>${omml}</w:p>`);
  const { objects } = inventory(readPackage(checked));
  check(objects.length === 1 && objects[0].kind === 'formula', 'Не удалось сохранить отдельную формулу.');
  const parsed = parseFormula(objects[0].omml, 'omml');
  check(!parsed.warnings.length && checkedOMML(parsed.tree) === omml,
    'При повторном открытии изменилась формула. Сохранение отменено.');
  return bytes;
}

export function demoDocx() {
  return makeDocument(`${heading}
<w:p>${text('За период T барабан делает один оборот. Найдём частоту, угловую скорость и путь за секунду.')}</w:p>
${numbered(1, run('ν=') + ratio(run('1'), run('T')))}
${numbered(2, run('ω=') + ratio(run('2π'), run('T')))}
${numbered(3, run('v=') + ratio(run('s'), run('T')))}
<w:p>${text('Если за оборот совершена работа A, средняя мощность равна')}</w:p>
<w:tbl><w:tblPr><w:tblW w:w="6400" w:type="dxa"/></w:tblPr>
<w:tblGrid><w:gridCol w:w="6400"/></w:tblGrid><w:tr><w:tc>
${numbered(4, run('P=') + ratio(run('A'), run('T')))}
</w:tc></w:tr></w:tbl>
<w:p>${text('Частота в формуле (')}<w:fldSimple w:instr=" REF CycleRate ">${text('1')}</w:fldSimple>${text(') измеряется в герцах.')}</w:p>
${heading}
<w:p>${text('Температуру T измеряют в кельвинах. Обозначение в этом разделе сохраняется.')}</w:p>
${numbered(5, run('β=') + ratio(run('1'), run('T')))}
${numbered(6, sub('δ', 'T') + run('=') + ratio(run('T−') + sub('T', '0'), sub('T', '0')))}`).bytes;
}
