import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../src/core/index.js';
import { prepareFormulaCopy } from '../../src/clipboard/index.js';
import { makeDraft } from '../../src/ui/model.js';
import { prepareCommon, writeCommon, fillCopyEvent } from '../../src/ui/common-copy.js';

const provider=(tree,target)=>prepareFormulaCopy(tree,target,core);
const source='\\frac{a}{2}';
const draft=makeDraft(source,'latex');
const plan=prepareCommon(draft,provider);
class Item {
  constructor(values) { this.values=values; }
}

test('Два представления одной дроби передаются одной записью',async()=>{
  const writes=[];
  const result=await writeCommon(plan,{write:entries=>writes.push(entries)},Item);
  assert.equal(result,'both');
  assert.equal(writes.length,1);
  assert.equal(writes[0].length,1);
  const {values}=writes[0][0];
  assert.deepEqual(Object.keys(values),['text/plain','text/html']);
  assert.equal(await values['text/plain'].text(),'\\('+source+'\\)');
  const html=await values['text/html'].text();
  assert.match(html,/^<math .*display="inline">/);
  assert.deepEqual(core.parseFormula(html,'mathml').tree,draft.tree);
  assert.ok(plan.routes.every(route=>route.outcome.receiver===null));
  assert.deepEqual(plan.warnings,[]);
});

test('Отказ записи не запускает повтор, отсутствие API оставляет текст',async()=>{
  const writes=[];
  const clipboard={
    write(){writes.push('denied');throw Error('denied');},
    writeText(text){writes.push(text);},
  };
  await assert.rejects(writeCommon(plan,clipboard,Item),/denied/);
  assert.deepEqual(writes,['denied']);
  assert.equal(await writeCommon(plan,clipboard,null),'plain');
  assert.equal(await writeCommon({text:source},clipboard,Item),'plain');
  assert.deepEqual(writes,['denied',plan.text,source]);
});

test('Чужая разметка и несовпадающий текст не становятся общей копией',()=>{
  const result=prepareCommon(draft,(_,target)=>({
    target,text:target==='word'?'<img src=x>':'other',warnings:[],
  }));
  assert.equal(result.text,source);
  assert.equal(result.html,undefined);
  assert.throws(()=>prepareCommon(draft,()=>{throw Error('private');}),/Проверьте результат/);
  assert.throws(()=>prepareCommon(makeDraft('','latex'),provider));
});

test('Блок из трёх строк сохраняет выравнивание в LaTeX',()=>{
  const input='\\begin{aligned}x&=1\\\\y&=2\\\\z&=3\\end{aligned}';
  const result=prepareCommon(makeDraft(input,'latex'),provider);
  assert.equal(result.html,undefined);
  assert.equal(result.text,input);
  assert.match(result.advisory,/выравнивания/);
  assert.equal(result.routes[0].target,'latex');
});

test('Событие сохраняет чужие данные и допускает отказ дополнительного типа',()=>{
  function event(fail) {
    const data=new Map();
    const e=new Event('copy',{cancelable:true});
    e.clipboardData={
      get types(){return [...data.keys()];},
      setData(type,text){if(type===fail) throw Error('denied');data.set(type,text);},
    };
    return e;
  }
  const e=event();
  assert.equal(fillCopyEvent(e,plan),'both');
  assert.ok(e.defaultPrevented);
  assert.deepEqual(e.clipboardData.types,['text/plain','text/html']);
  assert.equal(fillCopyEvent(e,plan),false);
  const occupied=event();
  occupied.clipboardData.setData('text/html','existing');
  assert.equal(fillCopyEvent(occupied,plan),false);
  assert.equal(occupied.defaultPrevented,false);
  assert.equal(fillCopyEvent(event('text/html'),plan),'plain');
  assert.throws(()=>fillCopyEvent(event('text/plain'),plan),/denied/);
});

test('Модель получателя выбирает одно из представлений общей записи',async()=>{
  let copied;
  const result=await writeCommon(plan,{write:([entry])=>{copied=entry.values;}},Item);
  assert.equal(result,'both');
  const text=await copied['text/plain'].text();
  const math=await copied['text/html'].text();
  assert.equal('до '+text+' после','до \\(\\frac{a}{2}\\) после');
  // Simulate compatible importers. Neither host's clipboard preference is assumed.
  const fromMarkup=core.parseFormula(math,'mathml').tree;
  const omml=core.serializeFormula(fromMarkup,'omml');
  assert.deepEqual(core.parseFormula(omml.text,'omml').tree,draft.tree);
  assert.match(text,/^\\\(.+\\\)$/);
  assert.deepEqual(core.parseFormula(text.slice(2,-2),'latex').tree,draft.tree);
  assert.ok(plan.routes.every(route=>route.outcome.receiver===null));
});

test('Пустой список от обработчика не отменяет местную проверку структуры',()=>{
  const atom=makeDraft('<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>AB</mi></math>','mathml');
  const result=prepareCommon(atom,(_,target)=>target==='docs'?
    {target,text:'\\(AB\\)',warnings:[]}:null);
  assert.equal(result.routes[0].target,'latex');
  assert.match(result.warnings.join(' '),/структур/i);
});
