import assert from 'node:assert/strict';
import test from 'node:test';
import {previewProject,editProject} from '../../src/files/macros.js';
import {readLocalFile,previewFile} from '../../src/files/model.js';

const define = value => '\\newcommand{\\R}{'+value+'}\n';
const call = '\\R^n\\to\\R';
const square = '\\newcommand{\\sq}[1]{#1^2}\n';
const real = define('\\mathbb{R}');

test('Project-local calls expand only in the preview', () => {
  for (const [text,expected] of [
    [real+call, '\\mathbb{R}^n\\to\\mathbb{R}'],
    [define('x')+square+'\\begin{equation}\\sq{\\R}\\end{equation}', 'x^2'],
    [define('y')+call, 'y^n\\to y'],
    [real+call, '\\mathbb{R}^n\\to\\mathbb{R}'],
  ]) {
    const result = previewProject(text);
    assert.equal(result.text,text);
    assert.deepEqual(result.tree,previewFile({text:expected,extension:'.tex'}).tree);
    assert.doesNotMatch(result.expanded,/\\(?:R|sq|newcommand)\b/);
  }
  assert.throws(()=>previewProject(square+call),/неизвестный макрос.*\\R/i);
  assert.throws(()=>previewFile({text:real+call,extension:'.tex'}));
});

test('Explain unresolved commands, ambiguous definitions and cycles', () => {
  assert.throws(()=>previewProject(real+'\\missingmacro'),/неизвестный макрос.*\\missingmacro/i);
  assert.throws(()=>previewProject(real+'\\frak{x}{y}'),/опечатка.*\\frac/i);
  for (const text of [square+'\\sq', real+define('y')+call, real+'\\Rmore']) {
    assert.throws(()=>previewProject(text),Error);
  }
  for (const text of [define('\\R')+call, define('\\Other')+'\\newcommand{\\Other}{\\R}\n'+call]) {
    assert.throws(()=>previewProject(text),/рекурс/i);
  }
});

test('Deny file, command and link directives even inside definitions', () => {
  for (const directive of ['\\input{other}','\\include{other}','\\write{test}','\\href{https://example.invalid}{x}']) {
    for (const text of [real+directive, define(directive)+call]) {
      assert.throws(()=>previewProject(text),/запрещ|недопустим/i);
    }
  }
});

test('Check source, definition count, output and work limits separately', () => {
  const size = /предел|размер/i;
  assert.throws(()=>previewProject((real+call).padEnd(16385)),size);
  const defs = Array.from({length:33},(_,i)=>'\\newcommand{\\Macro'+String.fromCharCode(65+Math.floor(i/26),65+i%26)+'}{x}\n');
  assert.doesNotThrow(()=>previewProject(defs.slice(0,32).join('')+'\\MacroAA'));
  assert.throws(()=>previewProject(defs.join('')+'\\MacroAA'),size);
  const long = define('x'.repeat(256))+Array(33).fill('\\R').join('+');
  assert.throws(()=>previewProject(long),size);
  const work = '\\newcommand{\\Pass}[1]{#1}\n'+'\\Pass{'.repeat(26)+'x'.repeat(3000)+'}'.repeat(26);
  assert.throws(()=>previewProject(work),/предел|размер|операци/i);
});

test('A bare project keeps every original byte around an exponent edit', async () => {
  const text = real.trimEnd()+'\r\n'+square+call+'\r\n';
  const original = '\uFEFF'+text;
  const file = await readLocalFile(new File([original],'local.tex'),true);
  assert.equal(file.text,text);
  assert.equal(file.extension,'.tex');
  assert.deepEqual(Buffer.from(file.bytes),Buffer.from(original));
  const field = text.replaceAll('\r\n','\n');
  assert.equal(editProject(original,field),original);
  const edited = editProject(original,field.replace('^n','^3'));
  assert.deepEqual(Buffer.from(edited),Buffer.from(original.replace('^n','^3')));
  assert.equal(previewProject(edited).text,edited);
});

test('Keep interior line endings across insertions and exponent changes',()=>{
  const text = '\\newcommand{\\R}{x}\r\n% keep\n\\R^n\\to\\R';
  const next = '% new\n'+text.replace(/\r\n/g,'\n');
  const expected = '% new\r\n'+text.replace('^n','^3');
  assert.equal(editProject(text,next.replace('^n','^3')),expected);
  assert.equal(editProject(editProject(text,next),next.replace('^n','^3')),expected);
});

test('Одинаковые строки с разными окончаниями удаляются по выделению',()=>{
  const header = '\\newcommand{\\R}{x}', last = '\\R^n\\to\\R';
  const original = header+'\r\n% keep\n% keep\r\n'+last;
  const field = header+'\n% keep\n'+last;
  const start = header.length+1;
  assert.equal(editProject(original,field,{start,end:start+7}),header+'\r\n% keep\r\n'+last);
  assert.equal(editProject(original,field,{start:start+7,end:start+14}),header+'\r\n% keep\n'+last);
  assert.equal(editProject(header+'\r\n% keep\n'+last,header+'\n'+last,
    {start:header.length,end:start+6}),header+'\n'+last);
});
