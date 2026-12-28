import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../src/core/index.js';
import { prepareFormulaCopy, readDocsEquation } from '../../src/clipboard/index.js';
import { makeDraft, prepareCopy } from '../../src/ui/model.js';
import { previewExport, previewFile, readLocalFile } from '../../src/files/model.js';
import { lossReview } from '../../src/ui/loss-review.js';
import { examples } from '../../bench/cases.mjs';
import { sum, integral, sine, logarithm } from '../clipboard/samples.js';

function review(input,target='docs') {
  const draft=typeof input==='string'?makeDraft(input,'latex'):input;
  const output=prepareCopy(draft,target,(tree,to)=>prepareFormulaCopy(tree,to,core));
  const before=structuredClone([draft,output]);
  const items=lossReview(draft,output);
  assert.deepEqual([draft,output],before);
  for(const {fragment,reason} of items) {
    assert.ok(fragment.trim());
    assert.match(reason,/[а-яё]/i);
  }
  return items;
}

test('обмен с Google Документами — 12 эталонов, риск относится к конкретной части',()=>{
  const kinds={sum:'scope',integral:'scope',function:'scope',log:'scope',styled:'style',matrix:'matrix',padded:'matrix'};
  for(const {id,latex} of examples) {
    const items=review(latex);
    assert.deepEqual([...new Set(items.map(i=>i.kind))],kinds[id]?[kinds[id]]:[],id);
    if(id==='padded') assert.ok(items.some(i=>/строка 1.*столбец 2/i.test(i.fragment)&&/пустая ячейка/i.test(i.reason)));
  }
  const nested=review('\\frac{\\sum_{k=1}^{n}k^2}{\\log_2 x}');
  assert.ok(nested.some(i=>i.fragment.includes('\\sum_{k=1}^{n}k^{2}')&&!i.fragment.includes('\\log')));
  assert.ok(nested.some(i=>i.fragment.includes('\\log')&&!i.fragment.includes('\\sum')));
});

test('вставка из Google Документов оставляет соседний фрагмент вне аргумента',()=>{
  for(const payload of [sum,integral,sine,logarithm]) {
    const {source,format,tree,warnings}=readDocsEquation(payload,core);
    const draft=makeDraft(source,format,{tree,warnings});
    assert.ok(review(draft,'word').some(i=>i.kind==='detached'),source);
    assert.deepEqual(draft.tree,tree);
    assert.equal(draft.source,source);
  }
});

test('предупреждение зависит от цели и не затрагивает обычные знаки',()=>{
  for(const latex of ['75\\degree','f\\dprime v','p\\bmod n=z','\\frac{\\sqrt{x+1}}{y-2}']) {
    for(const to of ['word','docs','mathml']) assert.deepEqual(review(latex,to),[],latex+' '+to);
  }
  const color='\\textcolor[HTML]{A32754}{q}';
  for(const to of ['docs','ascii']) assert.ok(review(color,to).some(i=>i.kind==='style'&&i.fragment.includes('q')&&/A32754/i.test(i.fragment+i.reason)));
  assert.deepEqual(review(color,'mathml'),[]);
  assert.ok(review('\\binom{n}{k}').some(i=>i.kind==='binomial'));
  assert.ok(review('a\\ast b','word').some(i=>i.kind==='asterisk'));
});

test('сетка — 14 положений пустой ячейки, включая края строк',()=>{
  for(const [height,width] of [[2,2],[2,3],[1,4]]) {
    for(let n=0;n<height*width;n++) {
      const rows=Array.from({length:height},(_,y)=>Array.from({length:width},(_,x)=>
        y*width+x===n?'':'x').join('&'));
      const source='\\begin{matrix}'+rows.join('\\\\')+'\\end{matrix}';
      const where='строка '+(1+Math.floor(n/width))+', столбец '+(1+n%width);
      assert.ok(review(source).some(i=>i.kind==='matrix'&&i.fragment.includes(where)),source);
    }
  }
});

test('после повторного открытия .tex отметка следует за аргументом',async()=>{
  const draft=makeDraft('\\sum_{j=2}^{6}x^{3}','latex');
  const saved=previewExport(draft,'latex');
  const reopened=previewFile(await readLocalFile(new File([saved.text],'sum.tex')));
  assert.deepEqual(reopened.tree,draft.tree);
  assert.deepEqual(review(reopened.text),review(draft));
  const changed=review(reopened.text.replace('x','z'));
  assert.ok(changed.some(i=>i.kind==='scope'&&i.fragment.includes('z')));
  assert.ok(changed.every(i=>!i.fragment.includes('x')));
});

test('Потеря цвета в корне не скрывает изменение начертания в другом слагаемом',()=>{
  const items=review('\\sqrt{\\textcolor[HTML]{A32754}{q}}+\\mathbf{1}','unicodemath');
  assert.match(items.find(i=>i.kind==='style').fragment,/q.*A32754/i);
  const structure=items.find(i=>i.kind==='structure');
  assert.ok(structure);
  assert.match(structure.fragment,/1/);
  assert.doesNotMatch(structure.fragment,/q|sqrt|A32754/i);
});
