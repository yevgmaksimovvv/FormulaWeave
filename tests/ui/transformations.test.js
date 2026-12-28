import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import { transformationSource as make } from '../../src/ui/transformations.js';
import { readLocalFile, previewFile } from '../../src/files/model.js';
import { createSession } from '../../src/session/index.js';

const part=s=>s?parseFormula(s,'latex').tree:{type:'row',children:[]};
const block=rows=>({type:'matrix',layout:'equations',aligned:true,rows:rows.map(line=>line.map(part))});
const rows=[['x_i','=(a+b)^2'],['','=\\frac{c_j}{d}+e'],['','=f'+'+g_k'.repeat(60)]];
const input=rows.map(pair=>pair.join('')).join('\n');

test('Три строки, скобки и индексы сохраняются в файлах LaTeX и OMML',async()=>{
  const expected=block(rows), parsed=parseFormula(make(input),'latex');
  assert.deepEqual(parsed.warnings,[]);
  assert.deepEqual(parsed.tree,expected);
  for(const format of ['latex','omml']) {
    const {text,warnings}=serializeFormula(parsed.tree,format);
    assert.deepEqual(warnings,[]);
    if(format==='omml') {
      assert.match(text,/<m:eqArr\b/);
      assert.equal(text.match(/<m:aln\b/g)?.length,3);
    } else assert.match(text,/\\begin\{aligned\}/);
    const file=new File([text],format==='latex'?'block.tex':'block.xml');
    const reopened=previewFile(await readLocalFile(file));
    assert.deepEqual(reopened.tree,expected);
  }
});

test('Выбор знака учитывает вложенность и заменяет старую точку',()=>{
  const lines='(a=b)+c=d\nx_i+y=z';
  assert.deepEqual(part(make(lines)),block([['(a=b)+c','=d'],['x_i+y','=z']]));
  assert.deepEqual(part(make('(a=b)+c&=d\nx_i+y&=z','+')),block([['(a=b)','+c=d'],['x_i','+y=z']]));
  assert.deepEqual(part(make('a+b&+c=d\n&+z','manual')),block([['a+b','+c=d'],['','+z']]));
  for(const bad of ['a=b\n\nc=d','a=b\nx','(a=b\nx=y','a&=b&+c\nx=y']) assert.throws(()=>make(bad),bad);
  assert.throws(()=>make('a&=b\nc=d','manual'));
});

test('Чтение внешнего eqArr различает положение метки и обычный знак',()=>{
  const xml='<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:eqArr>'+
    '<m:e><m:r><m:t>a=b</m:t></m:r><m:r><m:rPr><m:aln/></m:rPr><m:t>+</m:t></m:r><m:r><m:t>c</m:t></m:r></m:e>'+
    '<m:e><m:r><m:rPr><m:aln/></m:rPr><m:t>+</m:t></m:r><m:r><m:t>d</m:t></m:r></m:e>'+
    '</m:eqArr></m:oMath>';
  const parsed=parseFormula(xml,'omml');
  assert.deepEqual(parsed.warnings,[]);
  assert.deepEqual(parsed.tree,block([['a=b','+c'],['','+d']]));
  const plain=parseFormula(xml.replaceAll('<m:aln/>',''),'omml');
  assert.ok(!plain.tree.aligned);
  assert.deepEqual(plain.tree.rows,[[part('a=b+c')],[part('+d')]]);
});

test('Проекция с потерей выравнивания предупреждает и оставляет точный исходник',()=>{
  const session=createSession(), source=make(input);
  session.setDraft(source,'latex');
  for(const format of ['mathml','ascii','unicodemath']) {
    session.selectFormat(format);
    const {draft}=session.current;
    assert.match(serializeFormula(draft.tree,format).warnings.join(' '),/выравниван/i,format);
    assert.equal(draft.source,source);
    assert.deepEqual(draft.tree,block(rows));
  }
});

test('Параметр положения aligned не попадает в математическое выражение',()=>{
  const session=createSession();
  for (const option of ['t','b','c']) {
    const source='\\begin{aligned}['+option+']x&=1\\\\y&=2\\end{aligned}';
    session.edit(source,false,'latex');
    assert.equal(session.current.draft.ready,false);
    assert.equal(session.current.draft.source,source);
    assert.match(session.current.draft.error,/положения aligned/);
  }
  const literal=part('\\begin{aligned}{[t]x}&=1\\\\y&=2\\end{aligned}');
  assert.equal(literal.aligned,true);
  assert.deepEqual(part(serializeFormula(literal,'latex').text),literal);
});
