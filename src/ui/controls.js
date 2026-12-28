import { icon } from './icons.js';
const $=id=>document.getElementById(id);

export function attachControls({field:port,source,workspace,assist,focus,focusTabs,command,notify,getPanel,updateOverflow}) {
  const field=port.element;
  for(const name of ['undo','redo','clear','copy','copyAs']) {
    $(name).addEventListener('pointerdown',event=>{
      if(event.pointerType==='mouse') event.preventDefault();
    });
  }
  for(const name of ['undo','redo','clear','copy','copyAs','restore']) $(name).onclick=()=>command(name);
  document.querySelector('.stage').addEventListener('click',event=>{
    if(event.target!==field) focus();
  });
  function zoom(delta) {
    const next=parseInt($('zoomReset').textContent,10)+delta;
    const amount=delta===0?100:Math.max(50,Math.min(200,next));
    $('zoomReset').textContent=amount+'%';
    $('zoomReset').setAttribute('aria-label',amount+'% — сбросить масштаб');
    if((amount===200 && document.activeElement===$('zoomIn')) ||
       (amount===50 && document.activeElement===$('zoomOut'))) $('zoomReset').focus();
    $('zoomIn').disabled=amount===200;
    $('zoomOut').disabled=amount===50;
    document.documentElement.style.setProperty('--zoom',amount/100);
    updateOverflow();
  }
  $('zoomReset').onclick=()=>zoom(0);
  $('zoomIn').onclick=()=>zoom(25);
  $('zoomOut').onclick=()=>zoom(-25);
  $('expand').onclick=()=>{
    const expanded=document.body.classList.toggle('expanded');
    $('expand').setAttribute('aria-pressed',String(expanded));
    $('expand').setAttribute('aria-label',expanded?'Свернуть редактор':'Развернуть редактор');
    $('expand').title=$('expand').getAttribute('aria-label');
    $('expand').innerHTML=icon(expanded?'collapse':'expand');
    focus();
  };

  let lastPosition='';
  field.addEventListener('keyup',event=>{
    if (!['Tab','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.code)) return;
    if(document.activeElement!==field) return;
    const line=port.positionNotice();
    if(lastPosition===line) return;
    $('positionNotice').textContent=line;
    lastPosition=line;
  },true);

  document.addEventListener('keydown',event=>{
    if(document.querySelector('dialog[open]') || getPanel()!=='editor' || event.isComposing) return;
    const ctrl=event.ctrlKey||event.metaKey;
    const key=event.code;
    const active=document.activeElement;
    function handle(fn) {
      event.preventDefault();
      event.stopImmediatePropagation();
      fn();
    }
    if(active===source && assist.handle(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if(ctrl && !event.altKey && ['KeyZ','KeyY'].includes(key) &&
        ([source,field].includes(active) || active?.closest('.fw-appearance'))) {
      handle(()=>command(key==='KeyZ'&&!event.shiftKey?'undo':'redo'));
    } else if(ctrl && !event.altKey && key==='KeyC' && active===field) handle(()=>command('copy'));
    else if(event.altKey&&!ctrl && key==='Digit1') handle(focus);
    else if(event.altKey&&!ctrl && key==='Digit2') handle(()=>source.focus());
    else if(event.altKey&&!ctrl && key==='Digit3') handle(focusTabs);
    else if(event.altKey&&!ctrl && key==='Digit4') handle(()=>$('structure').click());
    else if(event.altKey&&!ctrl && key==='Digit5') handle(()=>$('paletteSearch').click());
    else if(event.altKey&&!ctrl&&!event.shiftKey && key==='Digit6') handle(()=>workspace.focus(focusTabs));
    else if(event.altKey&&!ctrl&&!event.shiftKey && key==='Digit7') handle(workspace.settings);
    else if(event.altKey&&!ctrl&&!event.shiftKey && key==='Digit8') handle(()=>command('reorder'));
    else if(key==='Escape' && document.body.classList.contains('expanded')) handle(()=>$('expand').click());
    else if(key==='Escape' && !event.defaultPrevented && !ctrl && !event.altKey && !event.shiftKey &&
        (active===source || active===field) && $('word-return') && !$('word-return').hidden &&
        !$('word-return').disabled) handle(()=>$('word-return').click());
    else if(key==='Escape' && active!==field) handle(focus);
    else if(key==='Enter'&&ctrl&&active===source) handle(focus);
    else if(active===field && event.key==='\\' && !ctrl) {
      // Commands must go through the checked linear parser, not MathLive's raw
      // command mode. A backslash can start a fresh LaTeX entry immediately.
      handle(()=>{
        if(source.value) {
          source.focus();
          notify('Введите команду LaTeX в строке быстрого ввода.');
        } else {
          $('format').value='latex';
          $('format').dispatchEvent(new Event('change'));
          source.focus();
          source.value='\\';
          source.dispatchEvent(new Event('input'));
        }
      });
    }
  },true);
}
