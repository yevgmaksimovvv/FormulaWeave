// Only deterministic, synthetic DOCX files are opened, in a new Writer profile.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, writeFile, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {unzipSync} from 'fflate';
import {DOMParser} from '@xmldom/xmldom';
import {unitTree} from '../../src/session/units.js';
import {formulaDocx} from '../../src/docx/index.js';
import {office} from '../../src/core/xml.js';
import {parseFormula} from '../../src/core/index.js';

assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
assert.equal(process.env.RUNNER_OS,'Linux');
const root=await mkdtemp(join(tmpdir(),'formulaweave-writer-'));
const out=join(root,'second');
await mkdir(out);
const units=['m','kg·m·s⁻²','м/с','м/с²','°C','°С','\u2009°C'];
const files=units.map((_,i)=>'unit-'+i+'.docx');
const originals=units.map(v=>formulaDocx(unitTree(v)));
for(const [i,name] of files.entries()) await writeFile(join(root,name),originals[i],{flag:'wx'});
execFileSync('libreoffice',['-env:UserInstallation='+pathToFileURL(join(root,'profile')).href,
  '--headless','--nologo','--norestore','--convert-to','docx:Office Open XML Text',
  '--outdir',out,...files],{cwd:root,timeout:90000});
function evidence(bytes) {
  const part=unzipSync(bytes,{filter:entry=>entry.name==='word/document.xml'})['word/document.xml'];
  const doc=new DOMParser().parseFromString(new TextDecoder().decode(part),'application/xml');
  const equations=doc.getElementsByTagNameNS(office,'oMath');
  if (equations.length!==1) return {equations:equations.length};
  const math=equations.item(0);
  const runs=Array.from(math.getElementsByTagNameNS(office,'r'));
  const characters=runs.map(run=>run.getElementsByTagNameNS(office,'t').item(0)?.textContent ?? '').join('');
  const upright=runs.filter(run=>run.getElementsByTagNameNS(office,'nor').length ||
    run.getElementsByTagNameNS(office,'sty').item(0)?.getAttributeNS(office,'val')==='p').length;
  let exactTree=false, warnings=[], failure;
  const segments=runs.map(run=>{
    const chars=run.getElementsByTagNameNS(office,'t').item(0)?.textContent ?? '';
    const upright=!!(run.getElementsByTagNameNS(office,'nor').length ||
      run.getElementsByTagNameNS(office,'sty').item(0)?.getAttributeNS(office,'val')==='p');
    return [chars,upright];
  });
  try {
    const actual=parseFormula(math.toString(),'omml');
    warnings=actual.warnings;
    exactTree=JSON.stringify(actual.tree);
  } catch (error) { failure=error.message; }
  return {equations:1,characters,upright,runs:runs.length,
    powers:math.getElementsByTagNameNS(office,'sSup').length,segments,exactTree,warnings,failure};
}
for (const [i,name] of files.entries()) {
  const bytes=await readFile(join(out,name));
  assert.ok(bytes.length>0);
  const before=evidence(originals[i]), after=evidence(bytes);
  assert.equal(before.equations,1);
  assert.ok(before.exactTree);
  const same=before.exactTree===after.exactTree;
  assert.equal(after.equations,1);
  assert.equal(after.characters,before.characters);
  assert.equal(after.powers,before.powers);
  assert.deepEqual(after.segments,before.segments);
  if (!same) console.log('Reimport differs',units[i],before.exactTree,after.exactTree);
  delete before.exactTree;
  delete after.exactTree;
  assert.deepEqual(await readFile(join(root,name)),Buffer.from(originals[i]));
  console.log('Writer unit',JSON.stringify({input:units[i],before,after,same}));
}
