import { icon } from './icons.js';

export function populateOptions(element, mapping) {
  for(const [key,name] of Object.entries(mapping)) element.add(new Option(name,key));
}

// Подбираем свободный прямоугольник в видимой области страницы. Проверяем
// центр и края элементов, затем свободные промежутки между ними по вертикали.
function freeSpace(blocks,width,height,viewport) {
  const edge=8, last=viewport.width-width-edge, center=(viewport.width-width)/2;
  const positions=new Set([edge,center,last]);
  for(const block of blocks) {
    positions.add(block.right);
    positions.add(block.left-width);
  }
  let best;
  for(const x of positions) {
    if(x<edge || x>last) continue;
    let start=edge;
    function consider(end) {
      const available=Math.min(height,end-start);
      if(available<40) return;
      const score=end-Math.abs(center-x)/2;
      if(!best || available>best.height || (available===best.height && score>best.score)) {
        best={x,y:end-available,width,height:available,score};
      }
    }
    for(const block of blocks) {
      if(block.left>=x+width || block.right<=x) continue;
      consider(Math.min(block.top,viewport.height-edge));
      start=Math.max(start,block.bottom);
    }
    consider(viewport.height-edge);
  }
  return best;
}

function createNotifications(navigation,workspace) {
  const status=document.getElementById('notification');
  const frame=document.createElement('div'), close=document.createElement('button');
  frame.id='notice-frame';
  close.id='notice-dismiss';
  close.type='button';
  close.title='Скрыть уведомление';
  close.setAttribute('aria-label',close.title);
  close.innerHTML=icon('close');
  const home=document.createComment('notifications');
  status.before(frame,home);
  frame.append(status,close);
  const bar=document.querySelector('.bar'), meta=document.querySelector('.meta');
  let timer, pending, previousFocus, panelOnly=false;
  function place() {
    if(status.hidden) return;
    if(frame.classList.contains('copy-result')) return;
    const root=document.documentElement;
    const viewport={width:root.clientWidth,height:root.clientHeight};
    const scrollTop=status.scrollTop;
    frame.style.removeProperty('width');
    status.style.removeProperty('max-height');
    const natural=Math.ceil(frame.getBoundingClientRect().width);
    const focus=frame.contains(document.activeElement) ? previousFocus : document.activeElement;
    const controls=document.querySelectorAll('.brand,.meta,#navigation,button,input,textarea,select,summary,math-field,a[href],[tabindex],[contenteditable],:focus');
    const blocks=[];
    for(const el of controls) {
      if(el===document.body || frame.contains(el)) continue;
      const box=el.getBoundingClientRect();
      if(!box.width || !box.height || box.bottom<0 || box.top>viewport.height) continue;
      if(el.checkVisibility?.({visibilityProperty:true,contentVisibilityAuto:true})===false) continue;
      const pad=el===focus ? 7 : 4;
      blocks.push({left:box.left-pad,right:box.right+pad,top:box.top-pad,bottom:box.bottom+pad,
        priority:el===focus || bar.contains(el)});
    }
    blocks.sort((a,b)=>a.top-b.top);
    const header=bar.getBoundingClientRect();
    const left=(navigation.hidden ? bar.querySelector('.brand') : navigation).getBoundingClientRect().right;
    const right=meta.getBoundingClientRect().left;
    const x=(left+right-natural)/2, y=header.top+(header.height-frame.offsetHeight)/2;
    const height=frame.offsetHeight;
    let slot;
    if(right-left>=natural+16 && y>=6 && y+frame.offsetHeight<=Math.min(header.bottom,viewport.height)-6 &&
      !blocks.some(b=>b.left<x+natural && b.right>x && b.top<y+frame.offsetHeight && b.bottom>y)) {
      slot={x,y,width:natural,height:frame.offsetHeight};
    } else {
      // На узкой панели отдаём приоритет целому сообщению, затем доступной
      // для прокрутки области. Размер и положение не меняют поток документа.
      for(const width of new Set([natural,Math.min(natural,300),Math.min(natural,248),Math.min(natural,210),Math.min(natural,150)])) {
        frame.style.width=width+'px';
        const height=frame.offsetHeight;
        const candidate=freeSpace(blocks,width,height,viewport);
        if(!candidate) continue;
        if(candidate.height===height) {slot=candidate;break;}
        if(!slot || candidate.height*width>slot.height*slot.width) slot=candidate;
      }
    }
    if(!slot) {
      // При сплошной сетке команд оставляем сообщение у края экрана.
      // Навигация и текущий фокус важнее остальных элементов.
      const edgeHeight=Math.min(height,Math.max(40,Math.floor(viewport.height/3)));
      slot=freeSpace(blocks.filter(b=>b.priority),natural,edgeHeight,viewport);
      if(!slot) {
        const top=Math.max(8,header.bottom+4),bottom=Math.max(0,viewport.height-edgeHeight-8);
        const above=focus && focus.getBoundingClientRect().top>=top+edgeHeight+4;
        slot={x:Math.max(0,(viewport.width-natural)/2),y:above?top:bottom,width:natural,height:edgeHeight};
      }
    }
    // Keep the entire close button in view during the frame between a
    // narrower viewport and the scheduled recalculation of free space.
    frame.style.left='clamp(8px,'+slot.x+'px,calc(100% - '+(slot.width+8)+'px))';
    frame.style.top=slot.y+'px';
    frame.style.width=slot.width+'px';
    status.style.maxHeight=slot.height+'px';
    status.scrollTop=scrollTop;
    if(status.scrollHeight>status.clientHeight+1) status.tabIndex=0;
    else status.removeAttribute('tabindex');
  }
  function schedule() {
    if(status.hidden || pending) return;
    pending=requestAnimationFrame(()=>{pending=0;place();});
  }
  function dismiss() {
    clearTimeout(timer);
    const restore=frame.contains(document.activeElement);
    status.hidden=true;
    if(restore && previousFocus?.isConnected) previousFocus.focus({preventScroll:true});
  }
  close.onpointerdown=event=>event.preventDefault();
  close.onclick=dismiss;
  frame.addEventListener('focusin',event=>{
    if(!frame.contains(event.relatedTarget)) previousFocus=event.relatedTarget;
    clearTimeout(timer);
  });
  frame.addEventListener('focusout',event=>{
    if(!frame.contains(event.relatedTarget) && !status.hidden && !frame.classList.contains('copy-result')) {
      timer=setTimeout(dismiss,2600);
    }
  });
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape' && frame.contains(event.target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
    }
  },true);
  window.addEventListener('resize',schedule);
  document.addEventListener('scroll',event=>{
    if(!frame.contains(event.target)) schedule();
  },{capture:true,passive:true});
  document.addEventListener('focusin',schedule);
  const observer=new ResizeObserver(schedule);
  for(const node of [bar,navigation,workspace]) observer.observe(node);
  new MutationObserver(schedule).observe(status,{attributeFilter:['hidden'],childList:true});
  function notify(message,kind='info',{untilPanelChange=false,copyAdvice=false}={}) {
    panelOnly=untilPanelChange;
    clearTimeout(timer);
    // Уведомление с границами должно читаться даже там, где для всплывающей
    // плашки нет места. Выделяем собственную строку рядом с текущим вводом.
    const anchor=copyAdvice && (document.activeElement?.closest('.titlebar,.source-line') ||
      document.querySelector('#editorPanel .canvas'));
    if(anchor) {
      frame.classList.add('copy-result');
      frame.removeAttribute('style');
      status.style.removeProperty('max-height');
      status.removeAttribute('tabindex');
      anchor.after(frame);
    } else if(frame.classList.contains('copy-result')) {
      frame.classList.remove('copy-result');
      home.before(frame);
    }
    status.className=kind;
    status.textContent=message;
    status.hidden=!message;
    if(message) {
      status.scrollTop=0;
      if(anchor) {
        frame.scrollIntoView({block:'nearest',inline:'nearest'});
        return;
      }
      place();
      timer=setTimeout(dismiss,kind==='success'?2600:7500);
    }
  }
  return {notify,schedule,panelChanged() {if(panelOnly) dismiss();}};
}

export function createShell() {
  const navigation=document.getElementById('navigation');
  const workspace=document.getElementById('workspace');
  const actions=document.getElementById('extensionActions');
  const {notify,schedule,panelChanged}=createNotifications(navigation,workspace);
  const panels=new Map(), listeners=new Set();
  function onPanelChange(fn) {
    listeners.add(fn);
    return ()=>listeners.delete(fn);
  }
  let active='editor';
  function openPanel(id='editor') {
    if(!panels.has(id)) throw Error('Этот раздел редактора недоступен.');
    const previous=active;
    active=id;
    document.body.classList.remove('expanded');
    for(const [key,{panel,button}] of panels) {
      panel.hidden=key!==id;
      if(key===id) button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    }
    if(previous!==id) {
      panelChanged();
      for(const listener of listeners) listener(id,previous);
    }
    if(id==='editor') window.dispatchEvent(new Event('resize'));
    schedule();
  }
  function attach(id,label,panel) {
    const button=document.createElement('button');
    button.textContent=label;
    button.setAttribute('aria-controls',panel.id);
    button.onclick=()=>openPanel(id);
    navigation.append(button);
    panels.set(id,{panel,button});
  }
  function checkID(id) {
    if(!/^[a-z][a-z0-9_-]*$/i.test(id) || panels.has(id) || document.getElementById(id)) {
      throw Error('Разделу или команде нужен уникальный идентификатор.');
    }
  }
  function addPanel({id,label}) {
    checkID(id);
    const panel=document.createElement('section');
    panel.id=id;
    panel.hidden=true;
    panel.setAttribute('aria-label',label);
    workspace.append(panel);
    attach(id,label,panel);
    navigation.hidden=false;
    return panel;
  }
  function addAction({id,label,title,primary=false,onClick}) {
    checkID(id);
    const button=document.createElement('button');
    button.id=id;
    button.textContent=label;
    if(title) button.title=title;
    if(primary) button.className='primary';
    button.onclick=async event=>{
      try {await onClick(event);}
      catch(error) {notify(error.message,'error');}
    };
    actions.append(button);
    actions.hidden=false;
    return button;
  }
  attach('editor','Редактор',document.getElementById('editorPanel'));
  openPanel();
  return {notify,addPanel,addAction,openPanel,onPanelChange,getPanel:()=>active};
}
