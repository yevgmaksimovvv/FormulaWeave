import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import { rearrange } from '../../src/session/reorder.js';
import { readLocalFile, previewFile } from '../../src/files/model.js';

const tree=(text,format='latex')=>parseFormula(text,format).tree;
const nested='\\frac{a+\\frac{b_i-c^2}{d+e}}{f+g}';
const inside='numerator/children/2/numerator';

for(const [before,op,after] of [
  ['a+b',{from:'',wrap:'fraction'},'\\frac{a+b}{1}'],
  ['a+b',{from:'',term:1,wrap:'fraction'},'a+\\frac{b}{1}'],
  ['a+(b+c)',{from:'children/2/body',wrap:'fence'},'a+((b+c))'],
  ['a+b+c',{from:'',term:0,to:'',at:3},'b+c+a'],
  ['a-b+c',{from:'',term:1,to:'',at:0},'-b+a+c'],
  [nested,{from:inside,term:1,to:'denominator',at:1},'\\frac{a+\\frac{b_i}{d+e}}{f-c^2+g}'],
  [nested,{from:'numerator',term:0,to:inside,at:0},'\\frac{\\frac{a+b_i-c^2}{d+e}}{f+g}'],
]) test(before+' → '+after,async()=>{
  const input=tree(before), result=rearrange(input,op);
  assert.notEqual(result,input);
  assert.deepEqual(input,tree(before));
  assert.deepEqual(result,tree(after));
  for(const format of ['latex','omml']) for(const version of [input,result]) {
    const {text}=serializeFormula(version,format);
    assert.deepEqual(tree(text,format),version,format);
    const file=new File([text],format==='latex'?'equation.tex':'equation.xml');
    assert.deepEqual(previewFile(await readLocalFile(file)).tree,version,format);
  }
});

test('Отказ сохраняет исходное дерево',()=>{
  const input=tree(nested);
  for(const op of [
    {from:'numerator',term:1,to:inside,at:0},
    {from:'numerator',term:2,to:'denominator',at:0},
    {from:'numerator',term:0,to:'denominator',at:3},
    {from:'numerator',term:0,to:'numerator/children/3/body',at:0},
  ]) {
    assert.throws(()=>rearrange(input,op),JSON.stringify(op));
    assert.deepEqual(input,tree(nested));
  }
  assert.throws(()=>rearrange(tree('\\frac{a}{b}'),{from:'numerator',term:0,to:'denominator',at:1}));
  const broken=tree('a+(b+c)');
  broken.children[2].right=']';
  assert.throws(()=>rearrange(broken,{from:'',wrap:'fraction'}),/скобк/i);
});

test('Пробел не может сам остаться в индексе или заменить множитель',()=>{
  const text = 'x_{\\,-a}+b';
  assert.throws(()=>rearrange(tree(text),{from:'children/0/sub',term:1,to:'',at:2}));
  assert.throws(()=>rearrange(tree('a\\cdot\\,-b+c'),{from:'',term:1,to:'',at:3}));
});
