import { lossReview, showLossReview } from './loss-review.js';
import { showMatrix } from './matrix.js';
import { showReorder } from './reorder.js';
import { mountMathField } from './mathlive-field.js';
import { connectField } from '../session/field.js';
import { icon, mark } from './icons.js';
import { setupPalette } from './palette.js';
import { setupDialogs } from './dialogs.js';
import { formats, targets, unique, exportDraft, project } from './model.js';
import { createSession } from './session.js';
import { describe } from './description.js';
import { createShell, populateOptions } from './extensions.js';
import { attachTransfer } from './transfer.js';
import { attachLatexAssist } from './latex-assist.js';
import { attachWorkspace } from './workspace.js';
import { attachTransformations } from './transformations.js';
import { attachControls } from './controls.js';
import { showUnit } from './units.js';

const $ = id=>document.getElementById(id);
function text(node,value) { if(node.textContent!==value) node.textContent=value; }
function toggle(node,property,value) { if(node[property]!==value) node[property]=value; }
const placeholders = {
  auto:'Например, sqrt(x+1)/(y-2)', latex:'Например, \\frac{x+1}{2}',
  unicodemath:'Например, √(x+1)/(y−2)', ascii:'Например, sqrt(x+1)/(y-2)',
  mathml:'<math><mi>x</mi></math>', omml:'Вставьте XML уравнения Office Math',
};

export function createEditor(mountField=mountMathField) {
  for (const element of document.querySelectorAll('[data-icon]')) {
    element.outerHTML=element.dataset.icon==='mark'?mark:icon(element.dataset.icon);
  }
  const preferenceKey='formulaweave.slash-reading';
  let preference;
  try {preference=localStorage.getItem(preferenceKey);} catch { /* Optional storage. */ }
  const session=createSession(preference);
  preference=session.current.preference;
  const samples={fraction:$('readFraction'),slash:$('readSlash')};
  let shown;
  function showReadings() {
    const {readings,draft}=session.current;
    if(preference!==session.current.preference) {
      preference=session.current.preference;
      try {localStorage.setItem(preferenceKey,preference);} catch { /* Keep it in this session. */ }
    }
    $('readings').hidden=!readings;
    for(const [name,button] of Object.entries(samples)) {
      if(shown!==readings) {
        const sample=button.querySelector('span');
        sample.replaceChildren();
        if(readings) {
          const math=new DOMParser().parseFromString(readings.samples[name],'application/xml');
          sample.append(document.importNode(math.documentElement,true));
        }
      }
      button.disabled=session.composing;
      button.setAttribute('aria-pressed',String(readings?.[name].format===draft.format));
    }
    shown=readings;
  }
  const shell=createShell();
  const field=mountField($('field'),{
    notify:shell.notify,
    atLimit:columns=>session.current.draft.matrices?.some(({rows})=>rows[0].length===columns),
  });
  const {element,updateOverflow}=field;
  const source=$('source'), format=$('format');
  const canvas=document.querySelector('.canvas'), empty=canvas.querySelector('.empty');
  const listeners=new Set();
  const bindings=new Set();
  const draftKeys=new WeakMap();
  const emptyPrompt=empty.cloneNode(true);
  let description='', hintState='';
  populateOptions(format,{auto:'Авто',...formats});
  populateOptions($('target'),{...targets,original:'Исходник'});

  function focus() {
    if(field.disabled) return source.focus();
    field.focus();
  }
  // History can return to an earlier draft even though its revision changes.
  // Expose an opaque identity, never the editable object or its context.
  function getDraftKey() {
    const {draft}=session.current;
    if(!draftKeys.has(draft)) draftKeys.set(draft,Object.freeze({}));
    return draftKeys.get(draft);
  }
  function bindDraftContext(revision,context,expected=null) {
    binding.flush();
    const key=getDraftKey();
    if(!session.bindDraftContext(revision,context,expected)) return false;
    // Only the association changed. Keep the identity of this history entry.
    draftKeys.set(session.current.draft,key);
    // A previous document may still expose a return action for the old link.
    if(expected!==null) notifyListeners();
    else for(const listener of bindings) listener(context);
    return true;
  }
  function getDraft() {
    const {draft,view}=session.current;
    return {
      source:draft.source, format:draft.format, tree:structuredClone(draft.tree),
      warnings:unique(draft.warnings,draft.previewWarnings,field.warning),
      error:draft.error, ready:draft.ready, revision:session.revision,
      context:draft.context, viewFormat:view, target:transfer.getTarget(),
    };
  }
  function notifyListeners() {
    for(const fn of listeners) {
      try {fn(getDraft());}
      catch {shell.notify('Не удалось обновить связанный раздел. Проверьте его состояние.','error');}
    }
  }

  // Use native textarea sizing when available. Only the fallback needs
  // scrollHeight, and it runs at most once per frame after DOM updates.
  const autoSize=CSS.supports('field-sizing','content');
  let pendingSize=0;
  function resize() {
    if(!autoSize && !pendingSize) pendingSize=requestAnimationFrame(()=>{
      pendingSize=0;
      source.style.height='auto';
      source.style.height=source.scrollHeight+'px';
    });
    updateOverflow();
  }
  new ResizeObserver(([entry])=>{
    if(entry.contentRect.width) canvas.style.setProperty('--placeholder',entry.contentRect.width+'px');
  }).observe(empty);
  window.addEventListener('resize',resize);
  document.fonts.ready.then(resize);

  // Keep the live region mounted. Showing a previously hidden alert and
  // changing its text in one render can lose the announcement in AT-SPI.
  const alertText=document.createElement('div');
  alertText.id='editorAlert';
  alertText.className='sr-only';
  alertText.setAttribute('role','alert');
  alertText.setAttribute('aria-atomic','true');
  alertText.setAttribute('aria-live','assertive');
  alertText.setAttribute('aria-relevant','additions text');
  $('editorPanel').prepend(alertText);
  let alertTimer, pendingAlert='', lossMessage='';
  function deliverWarning() {
    clearTimeout(alertTimer);
    if(shell.getPanel()!=='editor') {
      alertText.textContent='';
      return;
    }
    if(!pendingAlert || alertText.textContent===pendingAlert) return;
    alertTimer=setTimeout(()=>{
      if(shell.getPanel()==='editor' && !document.querySelector('dialog[open]') &&
          (lossMessage ? !$('lossReview').hidden && lossMessage===pendingAlert :
            !$('warning').hidden && $('warning').textContent===pendingAlert)) {
        const live=document.createElement('span');
        live.textContent=pendingAlert;
        alertText.replaceChildren(live);
      }
    },650);
  }
  function announceWarning(message) {
    if(message===pendingAlert) return;
    pendingAlert=message;
    alertText.textContent='';
    deliverWarning();
  }
  // An alert delayed behind a modal or a different panel stays pending.
  document.addEventListener('close',deliverWarning,true);
  shell.onPanelChange(deliverWarning);
  new MutationObserver(deliverWarning).observe($('editorPanel'),{attributes:true,attributeFilter:['hidden']});
  function updateWarningFocus() {
    const box=$('warning');
    if(box.clientHeight>0 && box.scrollHeight>box.clientHeight) box.tabIndex=0;
    else box.removeAttribute('tabindex');
  }
  // Ширина меняется и при возвращении с другой панели, без события input.
  new ResizeObserver(updateWarningFocus).observe($('warning'));
  function showWarning() {
    updateWarningFocus();
    const box=$('warning');
    const active=document.activeElement;
    if(box.hidden || ![element,source].includes(active)) return;
    if($('notice-frame').classList.contains('copy-result') && !$('notification').hidden) return;
    const offset=box.getBoundingClientRect().bottom+12-window.innerHeight;
    if(offset<=0) return;
    if(box.getAttribute('role')==='status') {
      if(box.hasAttribute('data-boundaries')) {
        const room=Math.max(0,active.getBoundingClientRect().top-10);
        window.scrollBy(0,Math.min(room,offset));
      }
    } else box.scrollIntoView({block:'nearest'});
  }
  function render(revealWarning=true) {
    const {draft,view,saved}=session.current;
    const {kind,error,slots,ready,tree}=draft;
    let projection, output;
    try {projection=project(draft,view);}
    catch (failure) {
      session.selectFormat('auto');
      shell.notify(failure.message,'error');
      return render(revealWarning);
    }
    let copyError='';
    if(ready) {
      try {output=transfer.forCopy(false,true);}
      catch(failure) {copyError=failure.message;}
    }
    const warnings=unique(draft.warnings,draft.previewWarnings,projection.warnings,output?.warnings,field.warning);
    const hints=ready && !copyError ? unique(draft.advisory?.split('\n'),output?.advisory) : [];
    const hintOnly=hints.length && !warnings.length;
    const losses=lossReview(draft,output,projection,view);
    // Keep the focused textbox description and the delayed announcement
    // consistent. Some readers present the description before the alert.
    const reason=hintOnly && losses[0]?.kind==='scope' ? losses[0].reason : '';
    const warning=kind==='slots'
      ? field.disabled ? unique(draft.previewWarnings,field.warning).join('\n') : ''
      : error || copyError || unique(warnings,reason,hints).join('\n');
    lossMessage=showLossReview(losses,!session.composing && !!draft.source);
    const statusKind=copyError?'invalid':ready && warning?'notice':kind;
    toggle($('copy'),'disabled',session.composing || !ready);
    toggle($('copyAs'),'disabled',session.composing || !ready || !!copyError);
    toggle($('undo'),'disabled',!session.canUndo);
    toggle($('redo'),'disabled',!session.canRedo);
    toggle($('clear'),'disabled',!session.can('clear'));
    toggle($('structure'),'disabled',!tree);
    const showEmpty=field.empty;
    canvas.classList.toggle('is-empty',showEmpty);
    toggle(empty,'hidden',!showEmpty);
    if(showEmpty) {
      if(field.disabled) text(empty,'Используйте быстрый ввод');
      else if(kind==='invalid') text(empty,'Исправьте запись внизу');
      else if(!empty.childElementCount) empty.replaceChildren(...emptyPrompt.cloneNode(true).childNodes);
    }
    text(format.options[0],tree && formats[draft.format]?'Авто · '+formats[draft.format]:'Авто');
    if(format.value!==view || !session.composing && source.value!==projection.text) assist.reset();
    toggle(format,'value',view);
    if(!session.composing && source.value!==projection.text) source.value=projection.text;
    toggle(source,'placeholder',placeholders[view]);
    const invalid=String(kind==='invalid' || kind==='incomplete');
    if(source.getAttribute('aria-invalid')!==invalid) source.setAttribute('aria-invalid',invalid);
    toggle($('original'),'hidden',!projection.derived);
    if(projection.derived) text($('original'),'Исходник'+(formats[draft.format]?' · '+formats[draft.format]:''));
    const reinterpret=projection.derived && !['mathml','omml'].includes(view) &&
      !['mathml','omml'].includes(draft.format);
    toggle($('reinterpret'),'hidden',!reinterpret);
    if(reinterpret) text($('reinterpret'),'Прочитать исходник как '+formats[view]);
    showReadings();
    toggle($('restore'),'hidden',!saved);
    toggle($('restore'),'disabled',!session.can('restore'));
    toggle($('sourceOptions'),'hidden',!saved && !reinterpret);
    const box=$('warning');
    const role=hintOnly?'status':'alert';
    const boundaries=!!(output?.advisory || draft.detachedAdvice);
    box.toggleAttribute('data-boundaries',boundaries);
    if(box.getAttribute('role')!==role) box.setAttribute('role',role);
    toggle(box,'hidden',!warning);
    if(box.textContent!==warning) box.scrollTop=0;
    const live=role==='alert' || lossMessage?'off':'polite';
    if(box.getAttribute('aria-live')!==live) box.setAttribute('aria-live',live);
    text(box,warning);
    announceWarning(lossMessage || (role==='alert'?warning:''));
    toggle(box,'className',statusKind);
    if(!warning) box.removeAttribute('tabindex');
    const status=$('status');
    if(status.className!==statusKind || status.dataset.count!==String(slots)) {
      status.dataset.count=String(slots);
      status.className=statusKind;
      const suffix=slots%100>=11 && slots%100<=14?'полей':
        slots%10===1?'поле':[2,3,4].includes(slots%10)?'поля':'полей';
      const count=`<span>Ещё ${slots} ${suffix}</span>`;
      status.innerHTML={
        empty:'',
        invalid:icon('alert')+'<span>Ошибка<span class="extra"> ввода</span></span>',
        incomplete:slots?count:icon('alert')+'<span>Нет ввода</span>',
        slots:count,
        notice:icon('alert')+'<span>Проверить</span>',
        ready:icon('checked')+'<span>Готово<span class="extra"> к копированию</span></span>'
      }[statusKind];
    }
    const nextHint=kind==='slots'?'slots':tree?'move':'start';
    if(hintState!==nextHint) $('hint').innerHTML=kind==='slots'?
      '<kbd>Tab</kbd> Дальше <kbd class="next">Shift + Tab</kbd><span class="secondary">Назад</span>':
      !tree?'<kbd>Alt + 3</kbd> К инструментам':
      '<kbd>←</kbd><kbd>→</kbd> Курсор <kbd class="next">↑</kbd><kbd class="secondary">↓</kbd><span class="secondary">Между строками</span>';
    hintState=nextHint;
    description=kind==='invalid'?error:describe(tree);
    // The focused shadow textbox cannot reference the outer warning by ID.
    field.describe(description, !ready && role==='alert' ? warning : '');
    workspace.refresh();
    resize();
    if(warning && (!hintOnly || boundaries) && revealWarning) requestAnimationFrame(showWarning);
  }

  function update(revealWarning=true) {
    if($('notification').classList.contains('success')) $('notification').hidden=true;
    field.setAppearance(session.current.draft.appearance);
    binding.show();
    render(revealWarning);
    notifyListeners();
  }
  function setDraft(source,format='auto',options={}) {
    session.setDraft(source,format,options);
    update();
  }
  function setTree(tree,options={}) {
    session.setTree(tree,options);
    update();
  }
  const binding=connectField(session,field,sourceOnly=>{
    update();
    if(sourceOnly) source.focus();
  },()=>render(false));
  function insert(latex,template) {
    if(session.composing) return;
    field.insert(latex,template);
    binding.flush();
  }
  function command(name) {
    if(session.composing) return false;
    if(name==='copy' || name==='copyAs') return transfer.copy(undefined,name==='copyAs');
    if(name==='matrix') return showMatrix({session,binding,dialogs,update,focus,field});
    if(name==='reorder') return showReorder({session,binding,dialogs,update,focus});
    binding.flush();
    if(!session.run(name)) return false;
    update();
    if(name==='clear' || document.activeElement!==source && !document.activeElement?.closest('.fw-appearance')) focus();
    return true;
  }
  const undo=()=>command('undo'), redo=()=>command('redo');
  const assist=attachLatexAssist(source,format,commitSource,shell.notify);
  const dialogs=setupDialogs(tex=>{setDraft(tex,'latex');focus();},()=>{
    const error=$('warning');
    if(lossMessage) {
      const risks=Array.from($('lossItems').children, row=>row.textContent);
      return unique(risks, !error.hidden && error.textContent, description).join(' ');
    }
    if (!error.hidden && error.getAttribute('role')==='alert' && !description.includes(error.textContent)) {
      return error.textContent+' '+description;
    }
    return description;
  },assist.settings,()=>command('reorder'),{available:()=>session.current.draft.matrices?.length,open:()=>command('matrix')});
  attachTransformations({session,checkpoint:binding.checkpoint,open:dialogs.open,update,source});
  const transfer=attachTransfer({
    field,session,dialogs,notify:shell.notify,onPanelChange:shell.onPanelChange,refresh:render,insert,
    checkpoint:binding.checkpoint,load:(item,auto,view)=>{session.load(item,view,auto,view);update();focus();},
  });

  const focusTabs=setupPalette(insert);
  const workspace=attachWorkspace({field,source,session,insert,flush:binding.flush,notify:shell.notify});
  $('paletteSearch').onpointerdown=event=>{
    if(event.pointerType==='mouse') event.preventDefault();
  };
  $('paletteSearch').onclick=()=>{
    if(session.composing) return;
    const current=binding.checkpoint();
    const inSource=document.activeElement===source;
    const {value,selectionStart:start,selectionEnd:end}=source;
    const {view,draft}=session.current;
    if(!inSource) focus();
    dialogs.search(({latex,template})=>{
      if(!current() || view!==session.current.view || source.value!==value) {
        return shell.notify('Формула изменилась. Выберите место вставки ещё раз.','warning');
      }
      if(inSource) {
        source.focus();
        source.setSelectionRange(start,end);
        if(view!=='latex' && !(view==='auto' && (!value || draft.format==='latex' || /^[A-Za-z0-9+ =-]*$/.test(value)))) {
          return shell.notify('Вставьте знак в визуальное поле или выберите формат LaTeX. Ввод сохранён.','warning');
        }
        let selected=value.slice(start,end);
        if(selected && ['power','index','sum','integral','limit'].includes(template) &&
            !/^(?:[\p{L}\p{N}]|\\[a-zA-Z]+)$/u.test(selected)) {
          selected='\\left('+selected+'\\right)';
        }
        const substitute = text => text.replace(/#\?/g,'').replace(/#0/g,()=>selected);
        const afterBase = start > 0 && (template === 'power' || template === 'index');
        const marker = selected || afterBase ? latex.indexOf('#?') : latex.search(/#[0?]/);
        let slot = marker === -1 ? -1 : substitute(latex.slice(0,marker)).length;
        let piece=substitute(latex);
        if (/\\[A-Za-z]+$/.test(piece) && /[A-Za-z]/.test(value[end]??'')) piece+=' ';
        if (/\\[A-Za-z]*$/.test(value.slice(0,start)) && /^[A-Za-z]/.test(piece)) {
          piece=' '+piece;
          if (slot !== -1) slot++;
        }
        source.setRangeText(piece,start,end,'end');
        if (slot !== -1) source.setSelectionRange(start+slot,start+slot);
        commitSource();
        return;
      }
      if(field.disabled || draft.kind==='invalid' || (draft.source && field.empty)) {
        return shell.notify('Исправьте запись в строке ввода. Текущий текст сохранён.','warning');
      }
      insert(latex,template);
    });
  };
  attachControls({field,source,workspace,assist,focus,focusTabs,command,notify:shell.notify,getPanel:shell.getPanel,updateOverflow});
  $('unit').onclick=()=>{
    if(!session.composing) showUnit({session,binding,source,dialogs,update});
  };
  source.addEventListener('focus',showWarning);
  element.addEventListener('focus',()=>requestAnimationFrame(showWarning));
  // A native dialog can return focus to the textarea but collapse its range
  // to zero. Restore just that range, only for the same draft and view.
  source.addEventListener('blur',()=>{
    const modal=document.querySelector('dialog[open]');
    if(!modal) return;
    const {value,selectionStart,selectionEnd,selectionDirection}=source;
    const revision=session.revision;
    function restoreRange() {
      if(!modal.open && session.revision===revision && source.value===value) {
        source.setSelectionRange(selectionStart,selectionEnd,selectionDirection);
      }
    }
    source.addEventListener('focus',restoreRange,{once:true});
    modal.addEventListener('close',()=>source.removeEventListener('focus',restoreRange),{once:true});
  });
  // After input the browser reports a collapsed caret. Test the actual
  // selected range before replacement, not a string diff after the edit.
  let wholeRevision=null;
  source.addEventListener('beforeinput',event=>{
    if(session.composing) return;
    wholeRevision=event.inputType?.startsWith('insert') && source.value &&
      source.selectionStart===0 && source.selectionEnd===source.value.length ? session.revision : null;
  });
  function commitSource() {
    const replaceAll=wholeRevision===session.revision;
    wholeRevision=null;
    session.edit(source.value,false,session.current.view,'',replaceAll);
    update();
  }
  let originalSource;
  source.addEventListener('compositionstart',()=>{
    binding.flush();
    if(!session.beginComposition('source')) return;
    const {value,selectionStart,selectionEnd,selectionDirection}=source;
    originalSource={value,selectionStart,selectionEnd,selectionDirection};
    wholeRevision=source.selectionStart===0 && source.selectionEnd===source.value.length ? session.revision : null;
    render(false);
  });
  source.addEventListener('compositionend',event=>{
    if(!session.endComposition('source')) return;
    const {value,selectionStart,selectionEnd,selectionDirection}=originalSource;
    originalSource=null;
    // Chromium may have already deleted the original selection on cancel.
    if(event.data==='') {
      source.value=value;
      source.setSelectionRange(selectionStart,selectionEnd,selectionDirection);
    }
    if(value!==source.value) commitSource();
    else {
      wholeRevision=null;
      render(false);
    }
  });
  source.addEventListener('input',event=>{
    if(!session.composing && !event.isComposing) {
      commitSource();
      assist.input(event);
    }
  });
  function setViewFormat(value) {
    const revision=session.revision;
    session.selectFormat(value);
    if(session.revision!==revision) update();
    else render();
  }
  format.onchange=()=>{
    try {
      setViewFormat(format.value);
    } catch(error) {
      format.value=session.current.view;
      shell.notify(error.message,'error');
    }
  };
  $('lossSource').onclick=()=>{
    if(session.composing) return;
    binding.flush();
    if($('lossReview').hidden || !session.current.draft.source) return;
    if(!$('original').hidden) setViewFormat('auto');
    source.focus();
    source.select();
  };
  $('original').onclick=()=>{
    session.selectFormat('auto');
    render();
    source.focus();
  };
  for(const [name,button] of Object.entries(samples)) {
    button.onclick=()=>{
      binding.flush();
      if(session.chooseReading(name)) { update(); source.focus(); }
    };
  }
  $('reinterpret').onclick=()=>{
    binding.flush();
    const {draft,view,readings}=session.current;
    const name=Object.keys(samples).find(key=>readings?.[key].format===view);
    if(name) session.chooseReading(name);
    else session.edit(draft.source);
    update();
    source.focus();
  };
  render();
  focus();
  return Object.freeze({
    getDraft,getDraftKey,setDraft,setTree,setViewFormat,undo,redo,focus,
    bindDraftContext,checkpoint:binding.checkpoint,
    recover(value) {
      binding.flush();
      session.recover(value);
      update();
      source.focus();
    },
    getAppearance:session.getAppearance,
    // Extra warning lines must not scroll the next style button out of reach.
    setAppearance(options) {session.setAppearance(options);update(false);},
    exportFormula:format=>exportDraft(session.current.draft,format),
    onChange(fn) {listeners.add(fn);return ()=>listeners.delete(fn);},
    onBind(fn) {bindings.add(fn);return ()=>bindings.delete(fn);},
    getTarget:transfer.getTarget,setTarget:transfer.setTarget,
    setPasteReader:transfer.setPasteReader,setCopyProvider:transfer.setCopyProvider,
    ...shell,
  });
}
