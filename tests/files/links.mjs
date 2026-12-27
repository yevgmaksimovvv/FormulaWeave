// Compile only one of these two fixed articles in a fresh directory.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readLocalFile} from '../../src/files/model.js';
import {openEquation} from '../../src/files/equation.js';

const article = arg => Buffer.from([
  '\uFEFF\\documentclass{article}', '\\usepackage{amsmath}', '\\usepackage{hyperref}',
  '\\begin{document}', '% Проверка ссылок', '\\begin{align}',
  '  f(x)&=1\\label{first}\\\\',
  '  g('+arg+')&=\\eqref{first}\\notag\\\\',
  '  h&=3\\tag{A}\\label{special}', '\\end{align}',
  '\\begin{gather}', '  \\sin(x)=4\\nonumber\\\\',
  '  y=5\\label{last}', '\\end{gather}',
  'See \\ref{first}, \\eqref{special}, \\ref{last}.', '\\end{document}', '',
].join('\r\n'));
const open = async bytes => openEquation(await readLocalFile(new File([bytes],'article.tex')));
const before = article('x'), after = article('z');
const edit = await open(before);
assert.ok(edit.change(edit.targets[1],'z'));
assert.deepEqual(Buffer.from(edit.text),after);

for (const [bytes,expected,arg] of [[Buffer.from(edit.original),before,'x'],[Buffer.from(edit.text),after,'z']]) {
  const dir = await mkdtemp(join(tmpdir(),'formulaweave-links-'));
  const file = join(dir,'article.tex');
  assert.deepEqual(bytes,expected);
  await writeFile(file,bytes,{flag:'wx'});
  const copy = await readFile(file);
  assert.deepEqual(copy,expected);
  assert.equal((await open(copy)).original,expected.toString());
  const run = (tool,...args) => execFileSync(tool,args,{cwd:dir,timeout:30000,encoding:'utf8',
    env:{PATH:process.env.PATH,HOME:dir,openin_any:'p',openout_any:'p'}});
  for (let i=0;i<2;i++) run('pdflatex','-no-shell-escape','-interaction=nonstopmode','-halt-on-error','article.tex');
  const log = await readFile(join(dir,'article.log'),'utf8');
  assert.doesNotMatch(log,/undefined references|Reference .* undefined|multiply defined|Rerun to get|duplicate ignored/i);
  const aux = await readFile(join(dir,'article.aux'),'utf8');
  const labels = [...aux.matchAll(/^\\newlabel\{(\w+)\}\{\{\{?(\w+)\}?\}\{1\}\{[^{}]*\}\{([^{}]+)\}/gm)];
  assert.deepEqual(labels.map(m=>[m[1],m[2]]),[['first','1'],['special','A'],['last','2']]);
  const names = labels.map(m=>m[3]);
  assert.equal(new Set(names).size,3);
  const pdf = 'article.pdf';
  const lines = run('pdftotext','-layout',pdf,'-').split('\n').map(s=>s.replace(/\s/g,'')).filter(Boolean);
  assert.deepEqual(lines,['f(x)=1(1)','g('+arg+')=(1)','h=3(A)','sin(x)=4','y=5(2)','See1,(A),2.','1']);
  const destinations = [...run('pdfinfo','-dests',pdf).matchAll(/^\s*1\s+\[.*?\]\s+"([^"]+)"/gm)].map(m=>m[1]);
  for (const name of names) assert.ok(destinations.includes(name),name);
  const objects = JSON.parse(run('qpdf','--json=2','--json-key=qpdf',pdf)).qpdf[1];
  const deref = x => typeof x==='string' ? objects['obj:'+x].value : x;
  const page = Object.values(objects).find(o=>o.value?.['/Type']==='/Page').value;
  const links = deref(page['/Annots']).map(deref).map(a=>{
    assert.equal(a['/Subtype'],'/Link');
    const action = deref(a['/A']);
    assert.equal(action['/S'],'/GoTo');
    return action['/D'];
  });
  assert.deepEqual(links,[names[0],...names].map(name=>'u:'+name));
  console.log('Verified printed rows, numbers and four PDF links for g('+arg+').');
}
