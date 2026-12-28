import { searchPalette } from './palette.js';

const $=id=>document.getElementById(id);
const key='formulaweave.workspace.v1';
const defaults={mode:'compact',pins:[]};
const templates=new Map(searchPalette('').filter(item=>item.template).map(item=>[item.template,item]));
const suggestions={
  selection:['brackets','power'],integral:['lower','upper'],matrix:['addRowAfter','addColumnAfter'],
};
const labels={
  brackets:'Заключить в скобки',power:'Возвести в степень',
  lower:'Нижний предел',upper:'Верхний предел',
  addRowAfter:'Добавить строку ниже',addColumnAfter:'Добавить столбец справа',
};
const marks={fraction:'½',root:'√',power:'xⁿ',index:'xₙ',brackets:'( )',absolute:'|x|',sum:'∑',
  integral:'∫',limit:'lim',matrix:'▦',lower:'∫↓',upper:'∫↑',addRowAfter:'+↓',addColumnAfter:'+→'};

function load() {
  try {
    const value=JSON.parse(localStorage.getItem(key));
    if(['compact','extended'].includes(value?.mode) && Array.isArray(value.pins) &&
        value.pins.length<=templates.size && value.pins.every(id=>templates.has(id))) {
      return {mode:value.mode,pins:[...new Set(value.pins)]};
    }
  } catch { /* Storage is optional. */ }
  return defaults;
}

export function attachWorkspace({field,source,session,insert,flush,notify}) {
  const row=$('contextTools');
  let layout=load(), inSource=false, previous='';
  function button(action) {
    const item=templates.get(action);
    const node=document.createElement('button');
    node.dataset.action=action;
    node.title=labels[action] ?? 'Вставить шаблон «'+item.name+'»';
    node.setAttribute('aria-label',node.title);
    const mark=document.createElement('b'), label=document.createElement('span');
    mark.setAttribute('aria-hidden','true');
    mark.textContent=marks[action];
    label.textContent=labels[action] ?? item.name;
    node.append(mark,label);
    node.onpointerdown=event=>{if(event.pointerType==='mouse') event.preventDefault();};
    node.onclick=()=>{
      if(session.composing || inSource) return;
      flush();
      refresh();
      if(!row.contains(node)) return;
      if(item) insert(item.latex,item.template);
      else {
        field.runTool(action);
        flush();
      }
    };
    return node;
  }
  function refresh() {
    const blocked=session.composing || inSource || field.disabled || session.current.draft.kind==='invalid';
    const context=blocked?'empty':field.toolContext?.() ?? 'plain';
    const extra=layout.mode==='extended'?['integral','matrix','sum','limit']:[];
    const actions=blocked?[]:[...new Set([...(suggestions[context]??[]),...layout.pins,...extra])];
    const signature=[context,layout.mode,...actions].join(' ');
    if(previous===signature) return;
    previous=signature;
    const active=row.contains(document.activeElement);
    row.dataset.context=context;
    row.dataset.mode=layout.mode;
    row.replaceChildren(...actions.map(button));
    row.hidden=!actions.length;
    if(active) {
      if(row.hidden) field.focus();
      else row.firstElementChild.focus({preventScroll:true});
    }
  }
  field.element.addEventListener('selection-change',refresh);
  field.element.addEventListener('focus',()=>{inSource=false;refresh();});
  source.addEventListener('focus',()=>{inSource=true;refresh();});
  row.onkeydown=event=>{
    const buttons=[...row.children], index=buttons.indexOf(event.target);
    if(index<0 || event.altKey || event.ctrlKey || event.metaKey) return;
    const next={ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:buttons.length-1}[event.key];
    if(!Number.isInteger(next)) return;
    event.preventDefault();
    buttons[(next+buttons.length)%buttons.length].focus();
  };

  function save(next) {
    let failed=false;
    try {
      if(next===defaults) localStorage.removeItem(key);
      else localStorage.setItem(key,JSON.stringify(next));
      layout=next;
    } catch {layout=defaults;failed=true;}
    delete $('workspaceSave').dataset.pending;
    if ($('latexSave')?.dataset.pending) {
      $('workspaceMode').value=layout.mode;
      for(const pin of $('workspacePins').querySelectorAll('input')) pin.checked=layout.pins.includes(pin.value);
      $('latexSnippets').focus();
    } else $('dialog').close();
    refresh();
    if(failed) notify('Не удалось сохранить настройки. В этом сеансе включён компактный вид без закреплений.','warning');
  }
  // The shortcuts dialog rebuilds its contents on every open.
  $('shortcuts').addEventListener('click',()=>{
    const options=document.createElement('details');
    options.id='workspaceOptions';
    options.innerHTML='<summary id="workspaceSettings" aria-keyshortcuts="Alt+7">Рабочая область · Alt + 7</summary>'+
      '<label for="workspaceMode">Вид</label><select id="workspaceMode"><option value="compact">Компактный</option><option value="extended">Расширенный</option></select>'+
      '<p>Под формулой появляются действия для выделения, пределов интеграла и ячеек матрицы. В расширенном виде рядом всегда есть интеграл, матрица, сумма и предел.</p>'+
      '<p>Нажмите Alt + 6, выберите действие стрелками и нажмите Enter. Если действий нет, откроется палитра.</p>'+
      '<fieldset id="workspacePins"><legend>Закрепить шаблоны</legend></fieldset>'+
      '<button class="primary" id="workspaceSave">Применить вид</button><button id="workspaceReset">Вернуть исходный вид</button>';
    $('dialogBody').prepend(options);
    $('workspaceMode').value=layout.mode;
    for(const [id,item] of templates) {
      const label=document.createElement('label'), box=document.createElement('input');
      box.type='checkbox';
      box.value=id;
      box.checked=layout.pins.includes(id);
      label.append(box,item.name);
      $('workspacePins').append(label);
    }
    options.addEventListener('change',()=>{ $('workspaceSave').dataset.pending='true'; });
    $('workspaceSave').onclick=()=>save({mode:$('workspaceMode').value,
      pins:[...$('workspacePins').querySelectorAll('input:checked')].map(box=>box.value)});
    $('workspaceReset').onclick=()=>save(defaults);
  });
  return {
    refresh,
    focus(fallback) {
      if(session.composing) return;
      if(row.hidden) fallback();
      else row.firstElementChild.focus();
    },
    settings() {
      if(session.composing) return;
      $('shortcuts').click();
      $('workspaceOptions').open=true;
      $('workspaceMode').focus();
    },
  };
}
