// Trusted fixture only. Never compile a file supplied by the editor or the caller.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readLocalFile} from '../../src/files/model.js';
import {openEquation} from '../../src/files/equation.js';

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
