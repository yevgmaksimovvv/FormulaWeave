import { serializeFormula } from '../core/index.js';
import { row } from '../core/tree.js';
import { rearrange, reorderGroups } from '../session/reorder.js';

const $ = id=>document.getElementById(id);
function latex(tree) {
  const {text,warnings}=serializeFormula(tree,'latex');
  if(warnings.length) throw Error('Запись LaTeX может изменить структуру. '+warnings.join(' '));
  return text;
}

export function showReorder({session,binding,dialogs,update,focus}) {
  const current=binding.checkpoint();
  const {draft,view}=session.current;
  const {tree}=draft.appearance?.base ?? draft;
  dialogs.open('Перенос и обёртки','<div id="reorder"></div>');
  const host=$('reorder');
  let groups;
  try {
    if(!draft.ready) throw Error('Сначала завершите ввод формулы.');
    groups=reorderGroups(tree);
    if(groups.reduce((n,g)=>n+g.terms.length+1,0)>300) throw Error('Слишком много частей для выбора. Продолжите в строке ввода.');
    latex(tree);
  } catch(error) {
    host.textContent=error.message;
    return;
  }
  host.innerHTML='<p>Выберите часть здесь. Перетащите слагаемое к черте или нажмите Enter на слагаемом и на черте. Esc закроет окно без изменений.</p>'+
    '<div id="reorderGroups"></div><div class="wrap-actions">'+
    '<button id="wrapFraction" disabled>В дробь со знаменателем 1</button>'+
    '<button id="wrapFence" disabled>В скобки</button></div>'+
    '<p role="status" id="reorderMessage"></p><code id="reorderPreview"></code>'+
    '<button id="applyReorder" class="primary" disabled>Применить</button>';
  const apply=$('applyReorder'), message=$('reorderMessage'), preview=$('reorderPreview');
  let selected,dragging,target,result;
  function point(button) {
    target?.removeAttribute('data-point');
    target=button;
    target?.setAttribute('data-point','');
  }
  function reset() {
    point(null);
    result=null;
    apply.disabled=true;
    preview.textContent='';
    message.textContent='';
  }
  function choose(button, moving=false) {
    reset();
    selected?.setAttribute('aria-pressed','false');
    selected=button;
    selected?.setAttribute('aria-pressed','true');
    $('wrapFraction').disabled=$('wrapFence').disabled=!button;
    if(button && !moving) message.textContent='Выбрано — '+button.getAttribute('aria-label');
  }
  function propose(action,button) {
    reset();
    if(!selected) {
      message.textContent='Сначала выберите слагаемое.';
      return;
    }
    const {from,term}=selected.dataset;
    try {
      const next=rearrange(tree,{from,term:term===''?undefined:Number(term),...action});
      const output=serializeFormula(next,'omml');
      if(output.warnings.length) throw Error(output.warnings.join(' '));
      preview.textContent=latex(next);
      message.textContent='Проверьте результат в LaTeX перед применением.';
      point(button);
      result=next;
      apply.disabled=false;
      apply.focus();
    } catch(error) {message.textContent=error.message;}
  }
  for(const {path,title,node,terms} of groups) {
    const group=document.createElement('div');
    group.className='move-group';
    const heading=document.createElement('strong');
    heading.textContent=title;
    group.append(heading);
    $('reorderGroups').append(group);
    function control(text,label,data) {
      const button=document.createElement('button');
      button.textContent=text;
      button.setAttribute('aria-label',title+' · '+label);
      Object.assign(button.dataset,data);
      group.append(button);
      return button;
    }
    function source(text,term) {
      const button=control(text,term===''?text:'Слагаемое '+(term+1)+' · '+text,{from:path,term});
      button.setAttribute('aria-pressed','false');
      button.onclick=()=>choose(button);
      if(term==='' || terms.length<2) return;
      button.draggable=true;
      button.ondragstart=event=>{
        // Keep the drop targets stationary while dragging.
        choose(button,true);
        dragging=button;
        event.dataTransfer.effectAllowed='move';
        event.dataTransfer.setData('application/x-formulaweave-move','term');
      };
      button.ondragend=()=>{
        if(dragging) choose(null);
        dragging=null;
      };
    }
    if(terms.length!==1) source('Целиком · '+serializeFormula(node,'latex').text,'');
    if(!terms.length) continue;
    for(let at=0;at<=terms.length;at++) {
      const button=control('│',at?'После слагаемого '+at:'Перед первым слагаемым',{to:path,at});
      button.onclick=()=>propose({to:path,at},button);
      button.ondragenter=button.ondragover=event=>{
        if(!dragging) return;
        event.preventDefault();
        event.dataTransfer.dropEffect='move';
        point(button);
      };
      button.ondragleave=()=>{if(dragging && target===button) point(null);};
      button.ondrop=event=>{
        event.preventDefault();
        if(!dragging) return;
        dragging=null;
        propose({to:path,at},button);
      };
      if(at<terms.length) {
        const {negative,items}=terms[at];
        source((negative?'− ':at?'+ ':'')+serializeFormula(row(items),'latex').text,at);
      }
    }
  }
  $('wrapFraction').onclick=()=>propose({wrap:'fraction'});
  $('wrapFence').onclick=()=>propose({wrap:'fence'});
  apply.onclick=()=>{
    if(!result || !$('dialog').open || !host.isConnected) return;
    if(!current() || session.current.view!==view) {
      reset();
      message.textContent='Формула изменилась. Откройте окно заново.';
      return;
    }
    try {session.setTree(result,{appearance:draft.appearance,warnings:draft.warnings});}
    catch(error) {message.textContent=error.message;return;}
    $('dialog').close();
    update();
    focus();
  };
  host.querySelector('[data-from]')?.focus();
}
