import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { examples } from '../../bench/cases.mjs';
import { checkOffice } from '../../bench/check.mjs';
import { makeSeries } from '../../bench/docx.mjs';
import { convertFormula } from '../../src/core/index.js';

const samples = ['fraction','sum','padded'].map(id => examples.find(item => item.id === id));
const original = samples.map(item => item.omml);
const edited = [original[0].replace('y-3','y-4'),original[1].replace('>2<','>5<'),original[2].replace('>q<','>z<')];

function fixture(t) {
  const root = fileURLToPath(new URL('../../bench/.local/',import.meta.url));
  mkdirSync(root,{recursive:true});
  const dir = mkdtempSync(join(root,'google-'));
  const path = join(dir,'private-sample.docx');
  t.after(() => { unlinkSync(path); rmdirSync(dir); });
  const cli = fileURLToPath(new URL('../../bench/google-docs.mjs',import.meta.url));
  function run(stage,status,bytes) {
    if (bytes) writeFileSync(path,bytes);
    const result = spawnSync(process.execPath,[cli,stage,path],{encoding:'utf8',windowsHide:true});
    assert.equal(result.status,status,result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr,/private-sample|private-content/);
    if (status === 2) return assert.equal(result.stdout,'');
    const data = JSON.parse(result.stdout);
    assert.equal(data.stage,stage);
    assert.deepEqual(data.rows.map(row => row.id),['fraction','sum','padded']);
    return data;
  }
  return {run,path};
}

test('the three synthetic examples retain their order and an existing file cannot be overwritten',t => {
  const {run,path} = fixture(t);
  run('create',0);
  assert.deepEqual(readFileSync(path),Buffer.from(makeSeries(original)));
  run('before',0);
  run('after',1);
  run('after',0,makeSeries(edited));
  run('create',2);
  assert.deepEqual(readFileSync(path),Buffer.from(makeSeries(edited)));
  run('before',2,makeSeries(original.slice(1)));
  run('before',2,'private-content');
});

test('export checks separate an empty sum argument, a missing grid and the remaining letters',t => {
  const {run} = fixture(t);
  const sum = edited[1].replace('<m:e><m:sSup>','<m:e/></m:nary><m:sSup>')
    .replace('</m:sSup></m:e></m:nary>','</m:sSup>');
  const flat = edited[2].replace(/<\/?m:(?:m|mr|e)>/gu,'');
  const result = run('after',1,makeSeries([edited[0],sum,flat]));
  assert.deepEqual(result.rows.map(row => row.result),['preserved','outside','no-grid']);
  assert.equal(result.matrixTextMatches,true);
  // An ungrouped summand still has a specific base and exponent.
  const stale = sum.replace('>5<','>2<');
  const staleBytes = makeSeries([edited[0],stale,flat]);
  assert.equal(run('after',1,staleBytes).rows[1].result,'different');
  assert.equal(run('before',1,staleBytes).rows[1].result,'outside');
  assert.equal(run('before',1,makeSeries([original[0],sum,flat])).rows[1].result,'different');
  const wrong = run('after',1,makeSeries([original[0],sum,flat.replace('>z<','>private-content<')]));
  assert.equal(wrong.rows[0].result,'different');
  assert.equal(wrong.matrixTextMatches,false);
});

test('the saved LaTeX restores the reference OMML locally, including the empty matrix cell',() => {
  for (const sample of samples) {
    const {text,warnings} = convertFormula(sample.latex,'latex','omml');
    assert.deepEqual(warnings,[]);
    assert.equal(checkOffice(sample,text),'preserved',sample.id);
  }
});
