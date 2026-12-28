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
await mkdir(join(root,'authored'));
const expected=new Map(), baseline=new Map();
for (const [id,[before,after]] of Object.entries(changes)) {
  const latex=id==='units' ? '42\\,\\mathrm{kg}' : examples.find(e=>e.id===id).latex;
  const index=id==='padded' ? latex.indexOf('&r')+1 : latex.lastIndexOf(before);
  assert.ok(index>=0);
  const target=latex.slice(0,index)+after+latex.slice(index+before.length);
  const tree=parseFormula(latex,'latex').tree;
  const wanted=parseFormula(target,'latex').tree;
  expected.set(id,wanted);
  baseline.set(id,tree);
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
for(const phase of ['edit','reopen','author','readback']) {
  execFileSync('/usr/bin/python3',[resolve('tests/transfer/libreoffice.py'),phase],
    {cwd:root,timeout:120000,stdio:'inherit'});
  reports[phase]=JSON.parse(await readFile(join(root,phase+'.json'),'utf8'));
  assert.equal(Object.keys(reports[phase]).length,phase==='author' || phase==='readback' ? 14 : 15);
}
// A new successful route cannot mask a regression in a previously exact one.
const common=['Math/fraction','Writer/fraction','Math/subsup','Writer/subsup','Math/sum','Writer/sum','Math/padded'];
const outbound=new Set(common);
const inbound=new Set([...common,'Math/styled','Writer/padded']);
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
      else console.log('Tree difference',label,JSON.stringify([read.tree,expected.get(id)]));
    } catch (error) {report.refused=error.name;}
  }
  console.log('Route evidence',JSON.stringify(report));
  if(report.edit==='edited' && report.sameStarMath && report.sameTree) outbound.delete(label);
}
console.log('Receiver attempts',JSON.stringify({total:15,native,readable,exact}));
// The complete per-route log includes known fidelity differences.
assert.deepEqual([native,readable],[15,15]);
assert.ok(exact>=7,'Fewer outbound structures matched than in the recorded run');

let created=0,open=0,matched=0,edited=0;
for (const [label,result] of Object.entries(reports.readback)) {
  const [office,id]=label.split('/');
  const report={label,created:reports.author[label].result,reopen:result.result};
  if(result.result==='reopened') {
    created++;
    try {
      const ext=office==='Writer'?'.docx':'.mml';
      const bytes=await readFile(join(root,'authored',id+ext));
      let input;
      if(office==='Writer') {
        const formulas=openDocx(bytes).objects.filter(item=>item.kind==='formula');
        assert.equal(formulas.length,1);
        input=parseFormula(formulas[0].omml,'omml');
      } else input=previewFile(await readLocalFile(new File([bytes],id+ext)));
      open++;
      report.sameTree=same(input.tree,baseline.get(id));
      report.warnings=input.warnings;
      if(report.sameTree) {
        matched++;
        const latex=serializeFormula(input.tree,'latex');
        const [from,to]=changes[id];
        const at=id==='padded'?latex.text.indexOf('&r')+1:latex.text.lastIndexOf(from);
        if(at>=0 && latex.text.slice(at,at+from.length)===from) {
          const changed=latex.text.slice(0,at)+to+latex.text.slice(at+from.length);
          const file=join(root,'returned','new-'+office+'-'+id+'.tex');
          await writeFile(file,changed,{flag:'wx'});
          const check=previewFile(await readLocalFile(new File([await readFile(file)],id+'.tex')));
          report.edited=same(check.tree,expected.get(id));
          if(report.edited) edited++;
        }
      }
    } catch(error) {report.refused=error.name;}
  }
  console.log('Independent inbound',JSON.stringify(report));
  if(report.created==='authored' && report.sameTree && report.edited) inbound.delete(label);
}
console.log('Inbound attempts',JSON.stringify({total:14,created,open,matched,edited}));
assert.deepEqual([created,open],[14,14]);
assert.ok(matched>=9 && edited>=9,'Fewer inbound structures or subsequent edits matched');
assert.deepEqual({outbound:[...outbound],inbound:[...inbound]},{outbound:[],inbound:[]},
  'Previously verified routes must still pass in their original direction');
