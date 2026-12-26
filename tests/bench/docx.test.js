import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { examples } from '../../bench/cases.mjs';
import { documentXml, makeSeries, reviewSeries, sha256 } from '../../bench/docx.mjs';
import { checkSeries, word } from '../../bench/check.mjs';

const equations = examples.map(sample => sample.omml);
const bytes = makeSeries(equations);
function changed(first) { return makeSeries([first,...equations.slice(1)]); }

test('the DOCX root requires the measured WordprocessingML name and namespace, not a specific prefix',() => {
  const original = documentXml(bytes);
  const repack = content => zipSync({...unzipSync(bytes),'word/document.xml':strToU8(content)});
  for (const wrong of [
    original.replace(word,'urn:other'),
    original.replaceAll('w:document','w:other'),
    original.replaceAll('w:document','document'),
  ]) assert.throws(() => documentXml(repack(wrong)),/WordprocessingML/);
  const alternate = original.replaceAll('w:','doc:').replace('xmlns:w=','xmlns:doc=');
  const rows = checkSeries(examples,documentXml(repack(alternate)));
  assert.equal(rows.length,12);
  assert.ok(rows.every(row => row.result === 'preserved'));
});

test('a paragraph can acquire a visible neighbour while the equation itself survives',() => {
  const withText = changed('<w:r><w:t>42+</w:t></w:r>' + equations[0]);
  const [first,second] = checkSeries(examples,documentXml(withText));
  assert.deepEqual(first,{id:'fraction',equationResult:'preserved',result:'outside-equation',signals:['adjacent-text']});
  assert.equal(second.result,'preserved');
  const spacer = changed(equations[0] + '<w:r><w:t> \u200B</w:t></w:r>');
  assert.equal(checkSeries(examples,documentXml(spacer))[0].result,'preserved');
  const shared = makeSeries([equations[0] + equations[1],...equations.slice(2)]);
  assert.deepEqual(checkSeries(examples,documentXml(shared))[0].signals,['shared-paragraph']);
});

test('transfer reports use file hashes, reject free text and separate mismatches from read failures',t => {
  const root = fileURLToPath(new URL('../../bench/.local/',import.meta.url));
  mkdirSync(root,{recursive:true});
  const dir = mkdtempSync(join(root,'protocol-'));
  const source = join(dir,'private-input.docx'), series = join(dir,'private-return.docx');
  writeFileSync(source,bytes);
  writeFileSync(series,bytes);
  t.after(() => { unlinkSync(source); unlinkSync(series); rmdirSync(dir); });
  const result = () => reviewSeries({source,series},examples);
  const initial = result().transfer;
  assert.equal(initial.status,'match');
  assert.equal(initial.input.sha256,sha256(bytes));
  assert.equal(initial.input.sha256,initial.output.sha256);
  assert.equal(initial.metadata.app,null);
  assert.equal(initial.metadata.edit,'not-tested');
  assert.equal(reviewSeries({series},examples).transfer.input,null);
  const metadata = {app:'word',version:'16.0.1.2',imported:'open-docx',exported:'save-docx',edit:'passed'};
  assert.deepEqual(reviewSeries({source,series,...metadata},examples).transfer.metadata,metadata);
  const invalid = reviewSeries({source,series,...metadata,version:'private-id'},examples);
  assert.equal(invalid.transfer.status,'error');
  assert.equal(invalid.transfer.metadata,null);
  writeFileSync(series,changed('<w:r><w:t>private-text</w:t></w:r>'+equations[0]));
  const diff = result();
  assert.equal(diff.transfer.status,'mismatch');
  assert.notEqual(diff.transfer.input.sha256,diff.transfer.output.sha256);
  assert.equal(diff.series[0].result,'outside-equation');
  writeFileSync(series,makeSeries(equations.slice(1)));
  const count = result();
  assert.equal(count.transfer.status,'mismatch');
  assert.equal(count.transfer.output.count,11);
  writeFileSync(series,changed('<private-tag>'));
  const broken = result();
  assert.equal(broken.transfer.status,'error');
  assert.equal(broken.transfer.output.reason,'unreadable-document');
  const absent = reviewSeries({series:join(dir,'private-path')},examples);
  assert.equal(absent.transfer.output.reason,'unreadable-file');
  assert.doesNotMatch(JSON.stringify([invalid,diff,count,broken,absent]),/private-|\.docx|protocol-/u);
});
