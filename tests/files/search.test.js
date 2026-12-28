import assert from 'node:assert/strict';
import test from 'node:test';
import {searchProject} from '../../src/files/search.js';

const file = (name,text) => new File([text],name,{lastModified:1234});
const first = '% \\frac{z}{x+1}\n\\begin{equation}\\frac{x+1}{q}+\\frac{a}{x+1}\\end{equation}';
const second = '\uFEFF% 𝑥 глава А\r\n\\begin{equation}\n\\frac{b}{x + 1}+\\frac{b}{x + 1}\\label{b}\r\n\\end{equation}\n\\ref{b}\r\n';
const a = file('a.tex',first), b = file('b.tex',second);
const fresh = (text=second) => file(b.name,text);

test('Match entire denominators, distinguish literal numerator and skip comments',async()=>{
  const {hits} = await searchProject([a,b],'x+1');
  assert.deepEqual(hits.map(h=>[h.name,h.environment,h.line,h.value]),[
    ['a.tex','equation',2,'x+1'],['b.tex','equation',3,'x + 1'],['b.tex','equation',3,'x + 1'],
  ]);
  for (const h of hits) assert.equal(h.source.slice(h.start,h.end),h.value);
  assert.equal((await searchProject([a,b],'x')).hits.length,0);
  const literal = await searchProject([a,b],'x+1','text');
  assert.deepEqual(literal.hits.map(h=>h.start),[first.indexOf('x+1',first.indexOf('\n')),first.lastIndexOf('x+1')]);
  await assert.rejects(async()=>literal.copy(literal.hits[0],'z',file(a.name,first)),Error);
});

test('Verify all original bytes before exporting one selected occurrence',async()=>{
  const result = await searchProject([a,b],'x+1');
  const hit = result.hits[2], pos = second.lastIndexOf('x + 1');
  assert.equal(hit.start,pos);
  assert.equal(hit.end,pos+5);
  for (const other of [undefined,b,file('wrong.tex',second),fresh(second.slice(1)),
    fresh(second.replace('А','Б')),fresh(second.replace('\r\n','\n'))]) {
    await assert.rejects(async()=>result.copy(hit,'y+1',other),Error);
  }
  await assert.rejects(async()=>result.copy(hit,'}\\input{z}{',fresh()),Error);
  const out = await result.copy(hit,'y+1',fresh());
  assert.deepEqual([out.format,out.copy,out.originalName],['latex',true,b.name]);
  assert.deepEqual(Buffer.from(out.text),Buffer.from(second.slice(0,pos)+'y+1'+second.slice(pos+5)));
  assert.deepEqual(Buffer.from(await a.arrayBuffer()),Buffer.from(first));
  assert.deepEqual(Buffer.from(await b.arrayBuffer()),Buffer.from(second));
  const reopened = [a,file('copy.tex',out.text)];
  assert.equal((await searchProject(reopened,'x+1')).hits.length,2);
  assert.equal((await searchProject(reopened,'y+1')).hits[0].start,pos);
});

test('Never follow includes or match examples, retain the reasons for skips',async()=>{
  const sample = '\\begin{equation}\\frac{a}{x+1}\\end{equation}';
  const examples = ['\\verb|'+sample+'|','\\begin{verbatim}',sample,'\\end{verbatim}',sample].join('\n');
  for (const mode of ['denominator','text']) {
    const result = await searchProject([file('examples.tex',examples),file('outside.tex','\\input{other}\n'+sample)],'x+1',mode);
    assert.deepEqual(result.hits.map(h=>[h.name,h.line]),[['examples.tex',5]]);
    assert.ok(result.skipped.some(s=>s.name==='outside.tex' && s.line===1 && s.message));
  }
});

test('Use an unambiguous selection of one through sixteen TeX files',async()=>{
  const batch = Array.from({length:16},(_,i)=>file(i+'.tex',first));
  assert.equal((await searchProject(batch,'x+1')).hits.length,16);
  for (const files of [[],[...batch,a],[a,file('A.tex',first)],[file('a.txt',first)]]) {
    await assert.rejects(searchProject(files,'x+1'),Error);
  }
});

test('Keep code at both ends out of full-denominator replacements and accept line breaks',async()=>{
  for (const den of ['x+1\\texttt{kg}','\\texttt{kg}x+1','x+\\texttt{kg}1']) {
    const source = '\\begin{equation}\\frac{a}{'+den+'}\\end{equation}';
    assert.deepEqual((await searchProject([file('units.tex',source)],'x+1')).hits,[]);
  }
  const sample = '\\begin{equation}\\frac{b}{x +\r\n 1}\\end{equation}';
  const found = await searchProject([file('line.tex',sample),file('empty.tex','')],'x+1');
  assert.equal(found.hits.length,1);
  const out = await found.copy(found.hits[0],'z',file('line.tex',sample));
  assert.deepEqual(out.reservedNames,['line.tex','empty.tex']);
  assert.equal(out.text,sample.replace('x +\r\n 1','z'));
});
