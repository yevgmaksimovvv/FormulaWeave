// This entry is bundled in test memory only. Production builds start at src/app.js.
import { createEditor } from '../../src/ui/editor.js';
import { parseFormula, serializeFormula } from '../../src/core/index.js';

const editor=createEditor();

const formula=String.raw`\frac{\sqrt{x+1}}{y-2}`;
const tree=parseFormula(formula).tree;
const source=serializeFormula(tree,'omml').text;
const doc=editor.addPanel({id:'document-test',label:'Документ'});
const library=editor.addPanel({id:'library-test',label:'Библиотека'});
const log=document.createElement('output');
log.id='revision-test';
doc.append(log);
editor.onChange(draft=>{
  log.textContent=JSON.stringify(draft);
  // A subscriber is not entitled to mutate the authoritative tree.
  if(draft.tree) draft.tree.type='test';
});

editor.addAction({
  id:'read-test',label:'Получить из Word',
  onClick() {
    editor.setDraft(source,'omml',{context:'selection-1',viewFormat:'latex'});
    editor.notify('Открыто уравнение Word.');
  },
});
const replace=editor.addAction({
  id:'write-test',label:'Заменить формулу',primary:true,
  onClick() {
    const {text}=editor.exportFormula('omml');
    editor.notify(text===source?'Уравнение совпадает с исходником.':'Уравнение изменено.');
  },
});
replace.disabled=true;
editor.onChange(({context,ready})=>{replace.disabled=context!=='selection-1'||!ready;});

function testButton(panel,id,fn) {
  const button=document.createElement('button');
  button.id=id;
  button.textContent=id;
  button.onclick=fn;
  panel.append(button);
}
testButton(doc,'actual-view',()=>editor.setViewFormat('omml'));
testButton(doc,'short-view',()=>editor.setViewFormat('latex'));
testButton(doc,'state-test',()=>{log.textContent=JSON.stringify(editor.getDraft());});
testButton(doc,'rows-test',()=>editor.setDraft(
  String.raw`\sum_{\begin{gathered}v\\k\\ \end{gathered}}^m a`,'mathlive'));
testButton(doc,'reload-test',()=>{
  const {source,format}=editor.getDraft();
  editor.setDraft(source,format);
});
testButton(library,'format-test',()=>{
  editor.setTree({type:'style',body:editor.getDraft().tree,variant:'bold',color:null});
  editor.openPanel();
  editor.focus();
});
editor.setPasteReader(data=>{
  if(!data.types.includes('application/x-test-formula')) return null;
  if(data.getData('application/x-test-formula')==='bad') throw Error('Повреждённая формула.');
  return {tree,format:'latex',source:'a+b',warnings:['Проверьте начертание.']};
});
editor.setCopyProvider((node,target)=>{
  if(target!=='docs') return null;
  return {target,format:'latex',text:'\\('+serializeFormula(node,'latex').text+'\\)',warnings:[],hint:'Проверьте вставку.'};
});
