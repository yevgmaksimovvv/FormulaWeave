import assert from 'node:assert/strict';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { openDocx } from '../src/docx/index.js';
import { examples, office } from './cases.mjs';
import { word } from './check.mjs';
import { makeSeries, sha256 } from './docx.mjs';

export const cases = [
  ...[50, 500, 2500, 5000].map(count => ({ name:'plain-' + count, count })),
  { name:'tables', count:50, tables:true },
];

const main = 'word/document.xml';
const pack = parts => zipSync(parts, { mtime:new Date(2000,0,1) });
const run = t => '<m:r><m:t>' + t + '</m:t></m:r>';
const field = code => '<w:fldSimple w:instr=" ' + code + ' "><w:r><w:t>1</w:t></w:r></w:fldSimple>';
const label = '<w:bookmarkStart w:id="1" w:name="Ratio"/>' + field('SEQ Formula') + '<w:bookmarkEnd w:id="1"/>';
const reference = '<w:p><w:r><w:t>Δ 𝛼 е\u0308 · см. </w:t></w:r>' + field('REF Ratio') + '</w:p>';
const control = ['styled','padded'].map(id =>
  '<w:p>' + examples.find(s => s.id === id).omml + '</w:p>').join('');
const cell = body => '<w:tc>' + body + '</w:tc>';
const table = rows => '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2800"/><w:gridCol w:w="2800"/></w:tblGrid>' +
  rows.map(([a,b]) => '<w:tr>' + cell(a) + cell(b) + '</w:tr>').join('') + '</w:tbl>';

function parts({ count, tables }, denominator) {
  const files = unzipSync(makeSeries([]));
  const paragraphs = Array.from({ length:count }, (_, i) =>
    '<w:p><m:oMath><m:f><m:num>' + run(i + 1) + '</m:num><m:den>' + run(denominator) +
    '</m:den></m:f></m:oMath>' + (tables && !i ? label : '') + '</w:p>');
  let body = paragraphs.join('');
  if (tables) {
    const rows = [[reference, control]];
    for (let i = 0; i < count; i += 2) {
      rows.push([paragraphs[i], table([['<w:p/>', paragraphs[i+1]]]) + '<w:p/>']);
    }
    body = table(rows);
  }
  files[main] = strToU8('<w:document xmlns:w="' + word + '" xmlns:m="' + office + '"><w:body>' +
    body + '<w:sectPr/></w:body></w:document>');
  return files;
}

export const documentBytes = sample => pack(parts(sample, 'T'));
export const targetHash = sample => sha256(parts(sample, 'τ')[main]);

export function verifyCopy(sample, bytes) {
  // Compare every uncompressed byte against the hand-built target. Reopening
  // separately checks ZIP ambiguity (duplicate keys can disappear on unzip).
  const doc = openDocx(bytes);
  const files = unzipSync(bytes);
  const expected = parts(sample, 'τ');
  assert.deepEqual(Object.keys(files).sort(), Object.keys(expected).sort());
  for (const [name, data] of Object.entries(expected)) {
    assert.equal(sha256(files[name]), sha256(data), 'Changed part ' + name);
  }
  assert.deepEqual(doc.warnings, []);
  assert.equal(doc.readOnly, '');
  assert.equal(doc.search({ symbol:'τ', role:'denominator' }).length, sample.count);
  assert.equal(doc.search({ symbol:'T', role:'denominator' }).length, 0);
  if (sample.tables) {
    for (const field of ['SEQ','REF']) assert.equal(doc.search({ field }).length, 1);
  }
  return sha256(files[main]);
}

// Append a byte to a DEFLATE stream while keeping both compressed sizes and
// the central directory offset consistent. No descriptors or comments here.
function trailingByte() {
  const bytes = pack({ [main]:strToU8('<w:p/>'.repeat(100)) });
  const result = new Uint8Array(bytes.length + 1);
  const view = new DataView(result.buffer);
  const start = new DataView(bytes.buffer).getUint32(bytes.length - 6, true);
  result.set(bytes.subarray(0,start));
  result.set(bytes.subarray(start),start + 1);
  const size = view.getUint32(18, true) + 1;
  view.setUint32(18, size, true);
  view.setUint32(start + 1 + 20, size, true);
  view.setUint32(result.length - 6, start + 1, true);
  return result;
}

export function checkCorruption() {
  const input = documentBytes(cases[0]);
  const files = unzipSync(input);
  const header = input.slice();
  header[14] ^= 1;
  const refused = {};
  for (const [id, bytes, message] of [
    ['truncated', input.slice(0,-1), 'Не найден каталог ZIP. Выберите незашифрованный файл DOCX.'],
    ['header', header, 'Повреждён ZIP или расходятся заголовки его частей.'],
    ['trailing', trailingByte(), 'В конце сжатой части ZIP есть лишние данные.'],
    ['duplicate', pack({ ...files, 'WORD/document.xml':files[main] }), 'Повторяющееся или неоднозначное имя части ZIP.'],
    ['xml', pack({ ...files, [main]:files[main].slice(0,-1) }), 'Некорректная разметка XML.'],
  ]) {
    assert.throws(() => openDocx(bytes), { message });
    refused[id] = message;
  }
  return refused;
}
