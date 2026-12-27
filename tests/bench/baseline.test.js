import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { openDocx } from '../../src/docx/index.js';
import { checkConversions, checkTex, checkTexCopy, editTexFragment } from '../../bench/baseline-core.mjs';
import { cases, checkCorruption, documentBytes, targetHash, verifyCopy } from '../../bench/baseline-docx.mjs';
import { compare, metrics, protocol, stamp, summarize, validate } from '../../bench/baseline-report.mjs';
import { sha256 } from '../../bench/docx.mjs';

test('five formats, exact warnings, invalid inputs and the original #11 cases', () => {
  const result = checkConversions();
  assert.equal(result.pairs, 75);
  assert.equal(result.forward, 12);
  assert.equal(result.reverse, 13);
  assert.equal(result.warnings.stacked.mathml.length, 2);
  assert.equal(Object.keys(result.refused).length, 5);
  assert.equal(Object.keys(checkCorruption()).length, 5);
});

test('the fragment harness rejects a lost reference or label even with identical formulas', () => {
  const { copy } = editTexFragment();
  checkTexCopy(copy);
  for (const removed of ['\\eqref{eq:second}', '\\ref{eq:first}', '\\label{eq:second}']) {
    assert.throws(() => checkTexCopy(copy.replace(removed, '')), assert.AssertionError);
  }
});

test('counting replacements misses one wrong denominator, a lost field and damage to other parts', () => {
  const sample = cases.find(s => s.tables);
  const doc = openDocx(documentBytes(sample));
  const hits = doc.search({ symbol:'T', role:'denominator' });
  assert.equal(hits.length, 50);
  const plan = doc.plan(hits.map(target => ({ target, text:'τ' })));
  assert.deepEqual(plan.warnings, []);
  doc.apply(plan);
  const bytes = doc.exportCopy();
  assert.equal(verifyCopy(sample, bytes), targetHash(sample));
  const files = unzipSync(bytes);
  const main = 'word/document.xml';
  for (const [part, from, to] of [
    [main, '<m:den><m:r><m:t>τ', '<m:den><m:r><m:t>θ'],
    [main, ' REF Ratio ', ' REF Other '],
    [main, '<w:fldSimple w:instr=" REF Ratio "><w:r><w:t>1</w:t></w:r></w:fldSimple>', ''],
    [main, 'm:val="b"', 'm:val="i"'],
    ['_rels/.rels', 'rId1', 'rId2'],
  ]) {
    const changed = strToU8(strFromU8(files[part]).replace(from, to));
    const broken = zipSync({ ...files, [part]:changed });
    assert.throws(() => verifyCopy(sample, broken), /Changed part/);
  }
});

function series(commit = 'a'.repeat(40)) {
  const controls = {
    conversions:checkConversions(), tex:checkTex(), corrupt:checkCorruption(),
    inputs:Object.fromEntries(cases.map(sample => [sample.name, sha256(documentBytes(sample))])),
  };
  const environment = {
    commit, dirty:false, utc:new Date().toISOString(), chromium:'158', node:'22', playwright:'1.65',
    formulaweave:'0.1.0', mathlive:'0.111.4', fflate:'0.8.4', xmldom:'0.9.12', platform:'linux', arch:'x64',
    hashes:Object.fromEntries(['index.html','app.js','app.css','lock'].map(file => [file, sha256(file)])),
  };
  const data = { protocol, id:randomUUID(), runs:1, environment, controls };
  data.trials = cases.map(sample => ({
    name:sample.name, round:1, stamp:stamp(data), chromium:environment.chromium, errors:[], ticks:1,
    documentSha256:targetHash(sample), metrics:Object.fromEntries(metrics.map(key => [key,1])),
  }));
  return { ...data, summary:summarize(data.trials) };
}

test('reject mixed versions, a reused run, missing or foreign rows, altered statistics and changed notices', () => {
  const a = series(), b = series(), other = series('b'.repeat(40));
  assert.equal(compare(a,b).tables.processingMs.length, 2);
  assert.throws(() => compare(a,a), /Same run/);
  assert.throws(() => compare(a,other), /Different versions/);
  for (const change of [
    data => data.trials.pop(),
    data => { data.trials[0] = other.trials[0]; },
    data => { data.environment.hashes['app.js'] = sha256('other'); },
    data => { data.trials[0].chromium = '159'; },
    data => { data.summary.tables.processingMs.median++; },
    data => { data.controls.conversions.warnings.implicit.pop(); },
    data => { data.trials[0].metrics.longestGapMs = null; },
  ]) {
    const copy = structuredClone(a);
    change(copy);
    assert.throws(() => validate(copy));
  }
});

test('a failed attempt stays in the denominator and cannot pass as a complete run', () => {
  const a = series();
  a.trials.at(-1).errors.push('save:timeout');
  a.summary = summarize(a.trials);
  const table = a.summary.tables;
  assert.equal(table.attempts, 1);
  assert.equal(table.failed, 1);
  assert.deepEqual(table.processingMs, { n:0, median:null, p95:null });
  assert.throws(() => validate(a));
});
