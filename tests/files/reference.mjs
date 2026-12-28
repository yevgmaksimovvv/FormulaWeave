// Trusted fixture only. Never compile a file supplied by the editor or the caller.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readLocalFile} from '../../src/files/model.js';
import {openEquation} from '../../src/files/equation.js';
import {editProject,previewProject} from '../../src/files/macros.js';
import {searchProject} from '../../src/files/search.js';

const trusted = digit => Buffer.from([
  '\uFEFF\\documentclass{article}', '\\begin{document}', '% Проверка ссылки',
  '\\begin{equation}', '  x^2 + x^' + digit + '  \\label{first} % x^2',
  '\\end{equation}', 'See equation \\ref{first}.', '\\end{document}', '',
].join('\r\n'));
const dir = await mkdtemp(join(tmpdir(),'formulaweave-reference-'));
const read = async bytes => openEquation(await readLocalFile(new File([bytes],'example.tex')));
const original = trusted('2'), expected = trusted('3');
const edit = await read(original);
assert.ok(edit.change(edit.targets[1],'3'));
const file = join(dir,'copy.tex');
await writeFile(file,edit.text,{flag:'wx'});
const copy = await readFile(file);
assert.deepEqual(copy, expected);
assert.equal((await read(copy)).original,expected.toString());
for (let i=0; i<2; i++) {
  execFileSync('pdflatex',['-no-shell-escape','-interaction=nonstopmode','-halt-on-error','copy.tex'],
    {cwd:dir,timeout:30000,env:{PATH:process.env.PATH,HOME:dir,openin_any:'p',openout_any:'p'}});
}
const log = await readFile(join(dir,'copy.log'),'utf8');
assert.doesNotMatch(log,/undefined references|Reference .* undefined|multiply defined|Rerun to get/i);
assert.match(await readFile(join(dir,'copy.aux'),'utf8'),/\\newlabel\{first\}\{\{1\}\{1\}/);
assert.match(log,/Output written on copy\.pdf/);
console.log('Two pdfLaTeX passes resolved first to equation 1 on page 1. One byte changed.');

// Only the two fixed versions of this three-file article may reach pdfLaTeX.
const main = Buffer.from([
  '\uFEFF\\documentclass{article}', '\\begin{document}',
  '\\begin{equation}\\label{power}\\input{formula}\\end{equation}',
  '\\input{chapter}', 'See equation \\ref{power}.', '\\end{document}', '',
].join('\r\n'));
const chapter = Buffer.from('% x^2\n\\begin{equation}y=x^2\\end{equation}\n');
const formula = digit => Buffer.from(
  '\\newcommand{\\localterm}{x}\r\n% Степень x^2\n  \\localterm^2 + \\localterm^'+digit+' % x^2\r\n');
const source = formula('2');
const selected = [new File([main],'main.tex'),new File([chapter],'chapter.tex'),new File([source],'formula.tex')];
const {hits,skipped} = await searchProject(selected,'x^2','text');
assert.deepEqual(hits.map(h=>[h.name,h.environment,h.line]),[['chapter.tex','equation',2]]);
for (const name of ['main.tex','formula.tex']) assert.ok(skipped.some(s=>s.name===name && s.message));
const unsupported = openEquation(await readLocalFile(selected[0]));
assert.ok(unsupported.issue);
assert.deepEqual(unsupported.targets,[]);
assert.deepEqual(Buffer.from(unsupported.original),main);

const input = await readLocalFile(selected[2],true);
const field = input.text.replace(/\r\n/g,'\n');
const start = field.lastIndexOf('\\localterm^2')+'\\localterm^'.length;
assert.equal(field[start],'2');
const revised = editProject(source.toString(),field.slice(0,start)+'3'+field.slice(start+1),{start,end:start+1});
const revisedBytes = Buffer.from(revised);
assert.equal(source.length,revisedBytes.length);
assert.equal(source.filter((value,i)=>value!==revisedBytes[i]).length,1);
for (const [digit,text] of [['2',source.toString()],['3',revised]]) {
  const project = previewProject(text);
  assert.equal(project.expanded.trim(),'x^2 + x^'+digit);
  const bytes = Buffer.from(project.text);
  assert.deepEqual(bytes,formula(digit));
  const cwd = await mkdtemp(join(tmpdir(),'formulaweave-project-'));
  for (const [name,data] of [['main.tex',main],['chapter.tex',chapter],['formula.tex',bytes]]) {
    await writeFile(join(cwd,name),data,{flag:'wx'});
    assert.deepEqual(await readFile(join(cwd,name)),data);
  }
  const run = (tool,...args) => execFileSync(tool,args,{cwd,timeout:30000,encoding:'utf8',
    env:{PATH:process.env.PATH,HOME:cwd,openin_any:'p',openout_any:'p'}});
  for (let i=0;i<2;i++) run('pdflatex','-no-shell-escape','-interaction=nonstopmode','-halt-on-error','main.tex');
  assert.doesNotMatch(await readFile(join(cwd,'main.log'),'utf8'),
    /undefined references|Reference .* undefined|multiply defined|Rerun to get/i);
  assert.match(await readFile(join(cwd,'main.aux'),'utf8'),/\\newlabel\{power\}\{\{1\}\{1\}/);
  const printed = run('pdftotext','-raw','main.pdf','-').replace(/\s/g,'');
  assert.ok(printed.includes('x2+x'+digit),printed);
  assert.ok(printed.includes('Seeequation1.'),printed);
  for (const [name,data] of [['main.tex',main],['chapter.tex',chapter],['formula.tex',bytes]])
    assert.deepEqual(await readFile(join(cwd,name)),data);
}
console.log('Verified local macro, one-byte exponent change and reference 1 in both three-file articles.');
