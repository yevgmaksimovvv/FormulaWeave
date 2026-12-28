import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { openDocx } from '../../src/docx/index.js';
import { formula, p, run, sample } from './fixtures.js';

const text = s => '<w:r><w:t xml:space="preserve">' + s + '</w:t></w:r>';
const math = formula(run('x'));
const name = id => 'FWEqu' + id.toString(16).padStart(32, 'a');
const marker = type => '<w:r><w:fldChar w:fldCharType="' + type + '"/></w:r>';

function field(id, bookmark, instruction, result) {
  const body = marker('begin') +
    '<w:r><w:instrText xml:space="preserve"> ' + instruction + ' </w:instrText></w:r>' +
    marker('separate') + text(result) + marker('end');
  const start = '<w:bookmarkStart w:id="' + id + '" w:name="' + bookmark + '"/>';
  const end = '<w:bookmarkEnd w:id="' + id + '"/>';
  return text(' (') + (bookmark ? start + body + end : body) + text(')');
}

const eq = (id, value, bookmark = name(id)) =>
  p(math + field(id, bookmark, 'SEQ FormulaWeave', value));
const ref = (id, value) => p(text('См.') +
  field(99, 'FWRef' + 'b'.repeat(32), 'REF ' + name(id) + ' \\h', value));

function inspect(body, options) {
  const bytes = sample(body, options);
  const original = bytes.slice();
  const doc = openDocx(bytes);
  const objects = structuredClone(doc.objects);
  const report = doc.diagnose();
  assert.ok(report.summary);
  assert.deepEqual(doc.diagnose(), report);
  assert.deepEqual(doc.objects, objects);
  assert.deepEqual([doc.revision, doc.dirty, doc.canUndo, doc.canRedo], [0, false, false, false]);
  const ids = new Set();
  for (const finding of report.findings) {
    assert.ok(finding.id && finding.label && finding.reason);
    assert.ok(!ids.has(finding.id));
    ids.add(finding.id);
    for (const destination of [finding.source, ...finding.targets]) {
      const item = objects.find(o => o.objectId === destination.objectId);
      assert.ok(item && destination.location);
      assert.equal(destination.kind, item.kind);
    }
  }
  const copy = doc.exportCopy();
  assert.deepEqual(bytes, original);
  assert.deepEqual(unzipSync(copy), unzipSync(original));
  assert.deepEqual(openDocx(copy).diagnose(), report);
  return report.findings;
}

test('REF follows its bookmark even when the cached display is stale', () => {
  const equations = eq(1, 1) + eq(2, 2);
  assert.deepEqual(inspect(equations + ref(2, 2)), []);
  const stale = inspect(equations + ref(2, 1)).find(f => f.code === 'stale');
  assert.equal(stale.source.objectId, 'o5');
  assert.ok(stale.targets.some(t => t.objectId === 'o3' || t.objectId === 'o4'));
});

test('removing the equation bookmark leaves a broken REF despite matching digits', () => {
  const findings = inspect(eq(1, 1, '') + ref(1, 1));
  assert.ok(findings.some(f => f.code === 'broken' && f.source.objectId === 'o3'));
  assert.ok(findings.some(f => f.code === 'missing'));
  const [candidate] = findings.find(f => f.code === 'broken').targets;
  assert.equal(candidate.objectId,'o1');
  assert.equal(candidate.candidate,true);
  const hidden = eq(1,1,'').replace(text(1),'<w:r><w:rPr><w:vanish/></w:rPr><w:t>1</w:t></w:r>');
  assert.equal(inspect(hidden + ref(1,1)).find(f=>f.code==='broken').targets.length,0);
});

test('a repeated number and a gap survive export without renumbering', () => {
  const findings = inspect(eq(1, 1) + eq(2, 3) + eq(3, 3));
  assert.ok(findings.some(f => f.code === 'gap'));
  assert.ok(findings.some(f => f.code === 'duplicate' && f.targets.length));
  assert.deepEqual(inspect(eq(1, 1) + eq(2, 3) + eq(3, 2)).map(f => f.code), ['order']);
  const duplicate = inspect(eq(1, 1) + eq(2, 2, name(1)) + ref(1, 1));
  assert.equal(duplicate.find(f => f.code === 'ambiguous').targets.length, 2);
});

test('manual numbers are for review and unrelated fields remain intact', () => {
  const foreign = p('<w:fldSimple w:instr="SEQ Figure">' + text(88) + '</w:fldSimple>') +
    p('<w:fldSimple w:instr="REF Other">' + text(88) + '</w:fldSimple>');
  const findings = inspect(p(math + text(' (17)')) + foreign);
  assert.deepEqual(findings.map(f => f.code), ['manual']);
  assert.equal(findings[0].source.objectId, 'o1');
});

test('chapter sequence restarts at 2.1 after 1.1 and 1.2', () => {
  const heading = title => p('<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' + text(title));
  function numbered(id, chapter, index) {
    const code = 'SEQ FormulaWeaveH1R \\r ' + index + " \\# \"'" + chapter + ".'0\"";
    return p(math + field(id, name(id), code, chapter + '.' + index));
  }
  const body = heading('1 Введение') + numbered(1, 1, 1) + numbered(2, 1, 2) +
    heading('2 Итоги') + numbered(3, 2, 1) + ref(3, '2.1');
  const styles = { related: [['styles', 'styles',
    '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/></w:style>']] };
  assert.deepEqual(inspect(body, styles), []);
  const withTab = body.replace(text('1 Введение'),text('1')+'<w:r><w:tab/></w:r>'+text('Введение'));
  assert.deepEqual(inspect(withTab, styles), []);
  assert.ok(inspect(heading('Первая') + numbered(1, 2, 1), styles).some(f => f.code === 'chapter'));
  assert.ok(inspect(body).some(f => f.code === 'chapter'), 'Missing style cannot establish visibility');
});

test('Проверка кода, границ и видимости полей без раскрытия скрытого результата', () => {
  const title = p('<w:pPr><w:outlineLvl w:val="0"/></w:pPr>' + text('Первая'));
  const wrong = 'SEQ FormulaWeaveH1R \\r 7 \\# "\'2.\'0"';
  const [notice] = inspect(title + p(math + field(1, name(1), wrong, '1.1')));
  assert.equal(notice.code, 'instruction');
  assert.match(notice.reason, /2\.7/);
  const number = eq(1, 1);
  for (const extra of ['<w:tab/>','<w:footnoteReference w:id="7"/>','<w:commentReference w:id="1"/>']) {
    const bad = number.replace(text(1), '<w:r>' + extra + '</w:r>' + text(1));
    assert.ok(inspect(bad).some(f => f.code==='uncertain'));
  }
  assert.ok(inspect(number.replace(text(' ('), text('('))).some(f => f.code==='missing'));
  for (const flag of ['0','off','false']) {
    assert.deepEqual(inspect(number.replace('w:fldCharType="begin"', 'w:fldLock="'+flag+'" w:fldCharType="begin"')),[]);
  }
  const hidden = ref(3, 814).replace(text(814),'<w:r><w:rPr><w:vanish/></w:rPr><w:t>814</w:t></w:r>');
  const report = inspect(number + hidden);
  assert.equal(report[0].code,'uncertain');
  assert.equal(report[0].targets.length,0);
  assert.ok(!JSON.stringify(report).includes('814'));
  const links = inspect(p(field(10, 'FWRef'+'c'.repeat(32),'REF '+name(9)+' \\h',1) +
    field(11, 'FWRef'+'d'.repeat(32),'REF '+name(9)+' \\h',1)));
  assert.equal(links.length,2);
  assert.notEqual(links[0].source.location,links[1].source.location);
});
