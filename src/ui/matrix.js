import { serializeFormula } from '../core/index.js';
import { empty } from '../core/tree.js';
import { editMatrix, matrixList } from '../session/matrix.js';

const $ = id=>document.getElementById(id);
const coordinates = (r,c)=>'Строка '+(r+1)+', столбец '+(c+1);
const size = rows=>rows.length+' × '+rows[0].length;

export function showMatrix({session,binding,dialogs,update,focus,field}) {
  const current=binding.checkpoint();
  const {draft,view}=session.current;
  const base=draft.appearance?.base ?? draft;
  dialogs.open('Строки и столбцы','<div id="matrixEditor"></div>');
  const host=$('matrixEditor');
  let tree=base.tree, index=0, row=0, column=0, matrices;
  try {
    if(!base.ready) throw Error('Сначала завершите ввод формулы.');
    matrices=matrixList(tree);
    const cursor=field.matrixCursor?.(matrices);
    if (cursor && matrices[cursor.index]?.rows[cursor.row]?.[cursor.column]) ({index,row,column}=cursor);
    if(!matrices.length) throw Error('В формуле нет матриц.');
  } catch(error) {
    host.textContent=error.message;
    return;
  }
  host.innerHTML='<select id="matrixIndex" aria-label="Матрица"></select>'+
    '<p>Стрелки выбирают ячейку. Shift со стрелкой перемещает строку или столбец. Esc отменяет все правки в окне.</p>'+
    '<p id="matrixPosition" role="status"></p><div id="matrixCells"></div>'+
    '<div id="matrixActions"></div><p id="matrixMessage" role="status"></p>'+
    '<button id="confirmMatrix" hidden>Подтвердить удаление</button>'+
    '<button class="primary" id="applyMatrix" disabled>Применить</button>';
  const grid=$('matrixCells'), select=$('matrixIndex'), apply=$('applyMatrix');
  const message=$('matrixMessage'), confirm=$('confirmMatrix'), actions=$('matrixActions');
  const captions=new WeakMap();
  function caption(node) {
    if(empty(node)) return '';
    if(node.type==='symbol' || node.type==='text') return node.value;
    if(!captions.has(node)) captions.set(node,serializeFormula(node,'latex').text);
    return captions.get(node);
  }
  let rows, selected, dirty=false;
  function reset() {
    confirm.hidden=true;
    confirm.onclick=null;
    message.textContent='';
    apply.disabled=!dirty;
  }
  function choose(r,c) {
    const cell=grid.children[r]?.children[c];
    if(!cell) return;
    reset();
    row=r;
    column=c;
    if(selected) {
      selected.tabIndex=-1;
      selected.setAttribute('aria-pressed','false');
    }
    selected=cell;
    cell.tabIndex=0;
    cell.setAttribute('aria-pressed','true');
    $('matrixPosition').textContent=coordinates(r,c)+' · '+size(rows);
    for(const button of actions.querySelectorAll('button')) {
      const {axis,action}=button.dataset;
      const [at,n]=axis==='row'?[r,rows.length]:[c,rows[0].length];
      button.disabled=action==='remove' && n===1 || action==='previous' && !at || action==='next' && at===n-1;
    }
    cell.focus({preventScroll:true});
    cell.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function draw() {
    reset();
    rows=matrices[index].rows;
    select.replaceChildren(...matrices.map((m,i)=>new Option('Матрица '+(i+1)+' · '+size(m.rows),i)));
    select.value=String(index);
    select.hidden=matrices.length===1;
    grid.replaceChildren();
    selected=null;
    actions.hidden=rows.some(line=>line.length!==rows[0].length);
    if(actions.hidden) {
      $('matrixPosition').textContent='Выровняйте строки матрицы в быстром вводе.';
      return;
    }
    const fragment=document.createDocumentFragment();
    for(const [r,line] of rows.entries()) {
      const group=document.createElement('div');
      for(const [c,node] of line.entries()) {
        const cell=document.createElement('button'), value=caption(node);
        cell.dataset.row=r;
        cell.dataset.column=c;
        cell.tabIndex=-1;
        cell.setAttribute('aria-pressed','false');
        cell.title=coordinates(r,c)+' · '+(value || 'Пусто');
        cell.setAttribute('aria-label',cell.title);
        cell.textContent=value || '·';
        group.append(cell);
      }
      fragment.append(group);
    }
    grid.append(fragment);
    choose(row,column);
  }
  select.onchange=()=>{
    index=Number(select.value);
    row=column=0;
    draw();
  };
  grid.onclick=event=>{
    const {row,column}=event.target.dataset;
    if(row!==undefined) choose(Number(row),Number(column));
  };
  function change(axis,action,confirmed=false) {
    reset();
    if(action==='remove' && !confirmed) {
      const cells=axis==='row'?rows[row]:rows.map(line=>line[column]);
      if(cells.some(node=>!empty(node))) {
        const label=axis==='row'?'строку '+(row+1):'столбец '+(column+1);
        message.textContent='Удалить '+label+' вместе с содержимым?';
        confirm.hidden=false;
        confirm.onclick=()=>change(axis,action,true);
        apply.disabled=true;
        confirm.focus();
        return;
      }
    }
    try {
      const result=editMatrix(tree,{index,row,column,axis,action});
      matrices=matrixList(result.tree);
      ({tree,row,column}=result);
      dirty=JSON.stringify(tree)!==JSON.stringify(base.tree);
      draw();
    } catch(error) {message.textContent=error.message;}
  }
  grid.onkeydown=event=>{
    if(event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const delta={ArrowUp:[-1,0],ArrowDown:[1,0],ArrowLeft:[0,-1],ArrowRight:[0,1]}[event.key];
    if(!delta) return;
    event.preventDefault();
    const [dr,dc]=delta;
    if(event.shiftKey) change(dr?'row':'column',dr+dc<0?'previous':'next');
    else choose(row+dr,column+dc);
  };
  for(const [axis,label,previous,next] of [['row','Строка','Вверх','Вниз'],['column','Столбец','Влево','Вправо']]) {
    const group=document.createElement('fieldset');
    const legend=document.createElement('legend');
    legend.textContent=label;
    group.append(legend);
    for(const [action,title] of Object.entries({before:'Вставить перед',after:'Вставить после',previous,next,remove:'Удалить'})) {
      const button=document.createElement('button');
      button.dataset.axis=axis;
      button.dataset.action=action;
      button.textContent=title;
      button.onclick=()=>change(axis,action);
      group.append(button);
    }
    actions.append(group);
  }
  apply.onclick=()=>{
    if(apply.disabled || !host.isConnected || !$('dialog').open) return;
    if(!current() || session.current.view!==view) {
      message.textContent='Формула изменилась. Откройте окно заново.';
      return;
    }
    try {session.setTree(tree,{appearance:draft.appearance,warnings:base.provenance},true);}
    catch(error) {message.textContent=error.message;return;}
    $('dialog').close();
    update();
    focus();
    if (!field.disabled && !field.matrixCursor?.(matrices,{index,row,column})) {
      $('source').focus();
    }
  };
  draw();
}
