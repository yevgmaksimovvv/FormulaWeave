// Receiver probes use generated examples only. Keep failures in the denominator.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, writeFile, readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {parseFormula,serializeFormula} from '../../src/core/index.js';
import {openDocx,prepareFormulaExport} from '../../src/docx/index.js';
import {readLocalFile,previewFile} from '../../src/files/model.js';
import {examples} from '../../bench/cases.mjs';
import {isDeepStrictEqual as same} from 'node:util';

assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
assert.equal(process.env.RUNNER_OS,'Linux');
const root=await mkdtemp(join(process.env.RUNNER_TEMP,'fw-transfer-'));
for (const name of ['native','returned']) await mkdir(join(root,name));
const changes={
  fraction:['3','7'],subsup:['2','7'],sum:['2','7'],function:['b','c'],
  styled:['v','w'],padded:['r','s'],units:['42','47'],
};
const expected=new Map();
for (const [id,[before,after]] of Object.entries(changes)) {
  const latex=id==='units' ? '42\\,\\mathrm{kg}' : examples.find(e=>e.id===id).latex;
  const index=id==='padded' ? latex.indexOf('&r')+1 : latex.lastIndexOf(before);
  assert.ok(index>=0);
  const target=latex.slice(0,index)+after+latex.slice(index+before.length);
  const tree=parseFormula(latex,'latex').tree;
  const wanted=parseFormula(target,'latex').tree;
  expected.set(id,wanted);
  const file=async (text,suffix) => previewFile(await readLocalFile(new File([text],id+suffix)));
  for (const [source,original] of [[latex,tree],[target,wanted]]) {
    const read=await file(source,'.tex');
    assert.deepEqual(read.tree,original);
    const exported=serializeFormula(read.tree,'latex');
    assert.deepEqual((await file(exported.text,'.tex')).tree,original);
  }
  const math=serializeFormula(tree,'mathml');
  await writeFile(join(root,id+'.mml'),math.text,{flag:'wx'});
  const doc=prepareFormulaExport(tree);
  await writeFile(join(root,id+'.docx'),doc.bytes,{flag:'wx'});
  if(id==='padded') {
    assert.ok(doc.writer);
    expected.set('padded-writer',wanted);
    await writeFile(join(root,'padded-writer.docx'),doc.writer.bytes,{flag:'wx'});
  }
  console.log('LaTeX file, original and edit verified',id,'MathML notices',math.warnings);
}
const reports={};
for(const phase of ['edit','reopen']) {
  execFileSync('/usr/bin/python3',[resolve('tests/transfer/libreoffice.py'),phase],
    {cwd:root,timeout:120000,stdio:'inherit'});
  reports[phase]=JSON.parse(await readFile(join(root,phase+'.json'),'utf8'));
  assert.equal(Object.keys(reports[phase]).length,15);
}
let native=0,exact=0,readable=0;
for(const [label,result] of Object.entries(reports.reopen)) {
  const [office,id]=label.split('/');
  const report={label,edit:reports.edit[label].result,reopen:result.result};
  if(result.result==='reopened') {
    native++;
    report.sameStarMath=reports.edit[label].starmath===result.starmath;
    try {
      const ext=office==='Writer'?'.docx':'.mml';
      const bytes=await readFile(join(root,'returned',id+ext));
      let read;
      if (office==='Writer') {
        const formulas=openDocx(bytes).objects.filter(item=>item.kind==='formula');
        assert.equal(formulas.length,1);
        read=parseFormula(formulas[0].omml,'omml');
      } else {
        read=previewFile(await readLocalFile(new File([bytes],id+ext)));
      }
      readable++;
      report.sameTree=same(read.tree,expected.get(id));
      report.warnings=read.warnings;
      if(report.sameTree) exact++;
    } catch (error) {report.refused=error.name;}
  }
  console.log('Route evidence',JSON.stringify(report));
}
console.log('Receiver attempts',JSON.stringify({total:15,native,readable,exact}));
assert.ok(native>0,'No receiver completed a native edit and restart');
