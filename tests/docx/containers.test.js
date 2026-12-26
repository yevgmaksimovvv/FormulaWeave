import assert from 'node:assert/strict';
import test from 'node:test';
import { openDocx } from '../../src/docx/index.js';
import { formula, fraction, p, run, sample, xmlText } from './fixtures.js';

const equation = formula(fraction(run('b'), run('T')));
const paragraph = p(equation);
const alt = inner => `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">` +
  `<mc:Choice Requires="w">${inner}</mc:Choice><mc:Fallback/></mc:AlternateContent>`;
const tr = (content, props = '') => `<w:tr><w:trPr>${props}</w:trPr>${content}</w:tr>`;
const tc = (props = '') => `<w:tc><w:tcPr>${props}</w:tcPr>${paragraph}</w:tc>`;
const table = (rows, props = '') => `<w:tbl><w:tblPr>${props}</w:tblPr>${rows}</w:tbl>`;
const box = `<w:txbxContent>${paragraph}</w:txbxContent>`;
const pict = shapes => p(`<w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml">${shapes}</w:pict></w:r>`);
const shape = (style = '') => `<v:shape style="${style}"><v:textbox>${box}</v:textbox></v:shape>`;

function drawing(strict, type, hidden = '', attr = '', wrapper = false) {
  const base = strict ? 'http://purl.oclc.org/ooxml/drawingml/' : 'http://schemas.openxmlformats.org/drawingml/2006/';
  const shapeNS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
  const content = `<s:wsp xmlns:s="${shapeNS}"><s:txbx>${box}</s:txbx></s:wsp>`;
  return p(`<w:r><w:drawing><d:${type} xmlns:d="${base}wordprocessingDrawing" ${attr}>
    <d:docPr id="1" name="Пример" ${hidden}/>
    <a:graphic xmlns:a="${base}main"><a:graphicData uri="${shapeNS}">
      ${wrapper ? `<a:future>${content}</a:future>` : content}
    </a:graphicData></a:graphic>
    </d:${type}></w:drawing></w:r>`);
}

function verify(body, strict, expected) {
  const bytes = sample(body, { strict });
  const doc = openDocx(bytes);
  const hits = doc.search({ symbol: 'T', role: 'denominator' });
  assert.equal(doc.readOnly, '');
  assert.deepEqual(hits.map(hit => hit.canReplace), expected);
  for (const [i, hit] of hits.entries()) {
    if (expected[i]) continue;
    assert.ok(hit.readOnly);
    assert.ok(!hit.canReplaceFormula && !hit.canReplaceFragment);
    assert.throws(() => doc.plan([{ target: hit, text: 'Z' }]));
    assert.throws(() => doc.plan([{ target: hit, scope: 'formula', omml: formula(run('A')) }]));
  }
  assert.throws(() => doc.plan(hits.map(target => ({ target, text: 'Z' }))));
  assert.equal(doc.revision, 0);
  doc.apply(doc.plan(hits.filter(hit => hit.canReplace).map(target => ({ target, text: 'Z' }))));
  let i = 0;
  const expectedText = xmlText(bytes).replace(/>T</g, token => expected[i++] ? '>Z<' : token);
  const result = doc.exportCopy();
  assert.equal(xmlText(result), expectedText);
  assert.deepEqual(openDocx(result).search({ symbol: 'Z' }).map(hit => hit.ordinal),
    hits.filter(hit => hit.canReplace).map(hit => hit.ordinal));
  doc.undo();
  assert.equal(xmlText(doc.exportCopy()), xmlText(bytes));
}

for (const strict of [false, true]) {
  test(`правки защищают только затронутую строку, ячейку, абзац или надпись, Strict = ${strict}`, () => {
    const rows = tr(tc(), '<w:del/>') + tr(tc(), '<w:ins/>') + tr(tc(), '<w:trPrChange/>') +
      tr(tc('<w:cellDel/>') + tc() + tc('<w:cellIns/>') + tc('<w:cellMerge/>') + tc('<w:tcPrChange/>')) + tr(tc());
    const changed = table(tr(tc()), '<w:tblPrChange/>') + p(`<w:pPr><w:pPrChange/></w:pPr>${equation}`) +
      p(`<w:pPr><w:rPr><w:del/></w:rPr></w:pPr>${equation}`) +
      p(`<w:r><w:rPr><w:rPrChange/></w:rPr><w:pict xmlns:v="urn:schemas-microsoft-com:vml">${shape()}</w:pict></w:r>${equation}`);
    verify(table(rows) + changed + paragraph, strict,
      [false, false, false, false, true, false, false, false, true, false, false, false, false, true, true]);
  });

  test(`скрытые и видимые надписи VML и DrawingML, Strict = ${strict}`, () => {
    const vml = pict(shape('visibility : Hidden !important') + shape('visibility: visible') +
      shape('display:none') + `<v:group style="visibility:hidden">${shape()}</v:group>` +
      `<v:future>${shape()}</v:future>` + shape()) + pict(box);
    const drawings = drawing(strict, 'inline', 'hidden="1"') + drawing(strict, 'inline', 'hidden="0"') +
      drawing(strict, 'anchor', 'hidden="true"') + drawing(strict, 'anchor', '', 'hidden="1"') +
      drawing(strict, 'anchor', '', 'hidden="false"') + drawing(strict, 'inline', '', '', true);
    verify(vml + drawings + paragraph, strict, [false, true, false, false, false, true, false,
      false, true, false, false, true, false, true]);
  });

  test(`только известные пути к уравнению разрешают запись, Strict = ${strict}`, () => {
    const wrappers = ['w:future', 'm:future', 'w:pPr', 'w:rPr', 'm:ctrlPr', 'w:body', 'w:sdtContent', 'w:fldSimple'];
    const unknown = wrappers.map(tag => p(`<${tag}>${equation}</${tag}>`)).join('') +
      `<w:future>${paragraph}</w:future>` + p(alt(equation)) +
      p(alt('').replace('<mc:Fallback/>', `<mc:Fallback>${equation}</mc:Fallback>`)) +
      p(`<w:sdt><w:sdtPr>${equation}</w:sdtPr></w:sdt>`);
    const known = paragraph + p(`<m:oMathPara>${equation}</m:oMathPara>`) +
      p(`<w:hyperlink w:anchor="local">${equation}</w:hyperlink>`) +
      `<w:sdt><w:sdtContent>${paragraph}</w:sdtContent></w:sdt>` +
      p(`<w:sdt><w:sdtContent>${equation}</w:sdtContent></w:sdt>`);
    verify(unknown + known, strict, [...Array(wrappers.length + 4).fill(false), ...Array(5).fill(true)]);
  });
}
