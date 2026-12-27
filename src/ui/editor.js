import { MathfieldElement } from 'mathlive';
import { icon, mark } from './icons.js';
import { setupPalette } from './palette.js';
import { setupDialogs } from './dialogs.js';
import { observeOverflow } from './overflow.js';
import {
  formats, targets, unique, exportDraft, project, editableText, makeDraft,
  maxVisualMatrixCells, matchesVisualMatrices, matrixCursorShift,
} from './model.js';
import { createSession } from './session.js';
import { describe, linkDescription } from './description.js';
import { createShell, populateOptions } from './extensions.js';
import { attachTransfer } from './transfer.js';
import { attachControls } from './controls.js';
import { installFieldAppearance, toField, fromField } from './appearance.js';
import { readFieldText, readExpandedFieldText } from './field-text.js';

const $ = id=>document.getElementById(id);
function text(node,value) { if(node.textContent!==value) node.textContent=value; }
function toggle(node,property,value) { if(node[property]!==value) node[property]=value; }
const placeholders = {
  auto:'Например, sqrt(x+1)/(y-2)', latex:'Например, \\frac{x+1}{2}',
  unicodemath:'Например, √(x+1)/(y−2)', ascii:'Например, sqrt(x+1)/(y-2)',
  mathml:'<math><mi>x</mi></math>', omml:'Вставьте XML уравнения Office Math',
};

export function createEditor({installClipboard} = {}) {
  for (const element of document.querySelectorAll('[data-icon]')) {
    element.outerHTML=element.dataset.icon==='mark'?mark:icon(element.dataset.icon);
  }
  MathfieldElement.fontsDirectory=null;
  MathfieldElement.soundsDirectory=null;
  MathfieldElement.locale='ru';
  const field=new MathfieldElement({mathVirtualKeyboardPolicy:'manual',maxMatrixCols:maxVisualMatrixCells});
  field.id='editor';
  field.setAttribute('aria-label','Формула');
  $('field').append(field);
  field.menuItems=[];
  field.smartFence=true;
  const setDescription=linkDescription(field);
  const setFieldAppearance=installFieldAppearance(field);
  const sink=field.shadowRoot?.querySelector('[part~="keyboard-sink"]');
  const session=createSession();
  const shell=createShell();
  // При попытке добавить столбец к уже полной строке MathLive отклоняет
  // команду до события input. Различаем отказ во вставке и край курсора.
  let atColumnLimit=false;
  field.addEventListener('beforeinput',event=>{
    if(event.inputType!=='insertText' ||
        !session.current.draft.matrices?.some(({rows})=>rows[0].length===field.maxMatrixCols)) return;
    atColumnLimit=true;
    queueMicrotask(()=>{atColumnLimit=false;});
  });
  field.addEventListener('announce',event=>{
    if(atColumnLimit && event.detail?.command==='plonk')
      shell.notify(`Достигнут предел столбцов на холсте — ${maxVisualMatrixCells}. Продолжите в строке ввода.`,'warning');
  });
  const source=$('source'), format=$('format');
  const canvas=document.querySelector('.canvas'), empty=canvas.querySelector('.empty');
  const updateOverflow=observeOverflow(field,$('field'));
  const listeners=new Set();
  const draftKeys=new WeakMap();
  let painting=false, lastValue='', description='', visualWarning='', hintState='';
  let pendingShortcut=false, fieldText=null;
  populateOptions(format,{auto:'Авто',...formats});
  populateOptions($('target'),targets);

  function focus() {
    if(field.disabled) return source.focus();
    if(document.activeElement!==field) HTMLElement.prototype.focus.call(field);
    if(!field.hasFocus()) field.focus();
  }
  // Closing a native dialog can focus the contenteditable keyboard sink while
  // leaving the browser's insertion point inside the dismissed dialog. Arrow
  // keys still reach MathLive in that state, but printable keys have no target.
  // Restore only the native selection, never the math selection or the draft.
  sink?.addEventListener('focus',()=>queueMicrotask(()=>{
    if(document.activeElement!==field || field.shadowRoot.activeElement!==sink || !sink.isContentEditable) return;
    const selection=window.getSelection();
    const anchor=field.shadowRoot.getSelection?.()?.anchorNode ??
      selection?.getComposedRanges?.({shadowRoots:[field.shadowRoot]})[0]?.startContainer ??
      selection?.anchorNode;
    if(!sink.contains(anchor)) selection?.selectAllChildren(sink);
  }));
  // History can return to an earlier draft even though its revision changes.
  // Expose an opaque identity, never the editable object or its context.
  function getDraftKey() {
    const {draft}=session.current;
    if(!draftKeys.has(draft)) draftKeys.set(draft,Object.freeze({}));
    return draftKeys.get(draft);
  }
  function bindDraftContext(revision,context) {
    const key=getDraftKey();
    if(!session.bindDraftContext(revision,context)) return false;
    // Only the association changed. Keep the identity of this history entry.
    draftKeys.set(session.current.draft,key);
    return true;
  }
  function getDraft() {
    const {draft,view}=session.current;
    return {
      source:draft.source, format:draft.format, tree:structuredClone(draft.tree),
      warnings:unique(draft.warnings,draft.previewWarnings,visualWarning),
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

  // MathLive's parser and typing mode are independent. Changing the mode
  // across a selection reinterprets its text, so keep the range out of it.
  function mathTyping() {
    if(field.mode==='math') return;
    const selection=field.selectionIsCollapsed ? null : field.selection;
    if(selection) field.position=0;
    field.mode='math';
    if(selection) field.selection=selection;
  }

  function replaceExpression(value) {
    const options={mode:'math',format:'latex',silenceNotifications:true,
      selectionMode:value.includes('\\placeholder{')?'placeholder':'after'};
    if(pendingShortcut && value) {
      // Unlike setValue(), insert clears the previous keystroke sequence.
      // Keep old styling out of the replacement.
      field.insert(value,{...options,insertionMode:'replaceAll',style:{}});
    } else {
      // setValue keeps an unchanged preview intact on appearance updates.
      // insert('') is a no-op at a collapsed caret, so end a pending shortcut
      // on clear with a navigation command instead.
      field.setValue(value,options);
      if(pendingShortcut) field.executeCommand('moveToMathfieldEnd');
    }
    pendingShortcut=false;
    mathTyping();
  }

  function showPreview() {
    const {draft,selection}=session.current;
    painting=true;
    visualWarning='';
    let projected='',checked=null;
    try {
      // Only core-generated LaTeX reaches the renderer. The original source
      // (including XML, pasted text and unsupported commands) stays in the model.
      field.disabled=false;
      const base=draft.appearance?.base ?? draft;
      const preview=editableText(base);
      projected=toField(preview??'');
      replaceExpression(projected);
      if (field.errors.length) throw Error();
      if(preview!==null && base.matrices?.length) {
        checked=readFieldText(field,null,null,projected);
        const expanded=readExpandedFieldText(field,projected,checked);
        if(expanded===null || !matchesVisualMatrices(base,fromField(expanded))) {
          replaceExpression('');
          field.disabled=true;
          visualWarning=expanded===null
            ? 'Не удалось сверить подписи ячеек матрицы. Правьте запись в строке ввода.'
            : 'Визуальное поле меняет ячейки матрицы. Правьте запись в строке ввода.';
          return;
        }
      }
      if(selection && selection.ranges.every(r=>r.every(offset=>offset>=0 && offset<=field.lastOffset))) {
        field.selection=selection;
      }
      field.disabled=preview===null;
    } catch {
      replaceExpression('');
      field.disabled=true;
      visualWarning='Эта формула не отображается в визуальном поле. Правьте её в строке ввода.';
    } finally {
      // MathLive mirrors the selection only when the field has focus.
      // Silent setValue also bypasses this mirror. Keep the actual textbox
      // value consistent after loading, clearing or travelling in history.
      if(sink) text(sink,field.selectionIsCollapsed?'':field.getValue(field.selection,'latex-expanded'));
      fieldText=checked && !field.disabled ? checked : readFieldText(field,null,null,projected);
      lastValue=fieldText.latex;
      painting=false;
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
    if(box.hidden || ![field,source].includes(active)) return;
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
      try {output=transfer.forCopy(false);}
      catch(failure) {copyError=failure.message;}
    }
    const warnings=unique(draft.warnings,draft.previewWarnings,projection.warnings,output?.warnings,visualWarning);
    const hints=ready && !copyError ? unique(draft.advisory?.split('\n'),output?.advisory) : [];
    const hintOnly=hints.length && !warnings.length;
    const warning=kind==='slots'
      ? field.disabled ? unique(draft.previewWarnings,visualWarning).join('\n') : ''
      : error || copyError || unique(warnings,hints).join('\n');
    const statusKind=copyError?'invalid':ready && warning?'notice':kind;
    toggle($('copy'),'disabled',!ready || !!copyError);
    toggle($('undo'),'disabled',!session.canUndo);
    toggle($('redo'),'disabled',!session.canRedo);
    toggle($('clear'),'disabled',!draft.source && !tree);
    toggle($('structure'),'disabled',!tree);
    const showEmpty=!lastValue;
    canvas.classList.toggle('is-empty',showEmpty);
    toggle(empty,'hidden',!showEmpty);
    if(showEmpty) {
      if(field.disabled) text(empty,'Используйте быстрый ввод');
      else if(kind==='invalid') text(empty,'Исправьте запись внизу');
      else if(!empty.childElementCount) empty.innerHTML='Введите формулу<span> или выберите шаблон</span>';
    }
    text(format.options[0],tree && formats[draft.format]?'Авто · '+formats[draft.format]:'Авто');
    toggle(format,'value',view);
    if(source.value!==projection.text) source.value=projection.text;
    toggle(source,'placeholder',placeholders[view]);
    const invalid=String(kind==='invalid' || kind==='incomplete');
    if(source.getAttribute('aria-invalid')!==invalid) source.setAttribute('aria-invalid',invalid);
    toggle($('original'),'hidden',!projection.derived);
    if(projection.derived) text($('original'),'Исходник'+(formats[draft.format]?' · '+formats[draft.format]:''));
    const reinterpret=projection.derived && !['mathml','omml'].includes(view) &&
      !['mathml','omml'].includes(draft.format);
    toggle($('reinterpret'),'hidden',!reinterpret);
    if(reinterpret) text($('reinterpret'),'Прочитать исходник как '+formats[view]);
    toggle($('restore'),'hidden',!saved);
    toggle($('sourceOptions'),'hidden',!saved && !reinterpret);
    const box=$('warning');
    const role=hintOnly?'status':'alert';
    const boundaries=!!(output?.advisory || draft.detachedAdvice);
    box.toggleAttribute('data-boundaries',boundaries);
    if(box.getAttribute('role')!==role) box.setAttribute('role',role);
    toggle(box,'hidden',!warning);
    if(box.textContent!==warning) box.scrollTop=0;
    text(box,warning);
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
    setDescription(description);
    resize();
    if(warning && (!hintOnly || boundaries) && revealWarning) requestAnimationFrame(showWarning);
  }

  function update(replace=true,revealWarning=true) {
    if($('notification').classList.contains('success')) $('notification').hidden=true;
    setFieldAppearance(session.current.draft.appearance);
    if(replace) showPreview();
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
  function syncVisual(event) {
    if(painting || event?.type==='input' && event.composedPath()[0]!==field) return;
    const next=readFieldText(field,fieldText);
    if(lastValue===next.latex && (fieldText?.signature??'')===(next.signature??'')) return;
    fieldText=next;
    lastValue=next.latex;
    pendingShortcut=true;
    visualWarning='';
    const previous=session.current.draft;
    session.edit(next.source,true,session.current.view,next.warning);
    const {draft}=session.current;
    const sourceOnly=(draft.appearance?.base ?? draft).preview===null;
    const shift=matrixCursorShift(previous,draft);
    const selection=field.selection;
    session.select(shift ? {...selection,ranges:selection.ranges.map(r=>r.map(offset=>offset+shift))} : selection);
    update(draft.promoted || sourceOnly || !!shift);
    if(sourceOnly) source.focus();
  }
  function insert(latex,template=null) {
    if(field.disabled) return shell.notify('Сначала завершите правку в строке ввода.','warning');
    focus();
    if(['power','index','sum','integral','limit'].includes(template)) {
      latex=latex.replace('#0','\\mleft.#0\\mright.');
    }
    // The automatic #0 substitution re-parses the ambiguous LaTeX of a
    // selection. Serialize the checked fragment when it contains text.
    if(latex.includes('#0') && !field.selectionIsCollapsed && fieldText?.runs.length) {
      const fragment=readFieldText(field,fieldText,field.selection);
      if(fragment.latex.includes('\\text{')) {
        try {
          const item=makeDraft(fromField(fragment.source),'mathlive',{},true);
          const safe=editableText(item);
          if(!item.ready || !safe || fragment.warning || item.warnings.length) throw Error();
          latex=latex.replace('#0',()=>safe);
        } catch {
          return shell.notify('Проверьте выделенный текст в строке ввода перед применением шаблона.','warning');
        }
      }
    }
    mathTyping();
    field.insert(toField(latex),{mode:'math',format:'latex',focus:true,selectionMode:'placeholder'});
    syncVisual();
  }
  function travel(action) {
    if(!action()) return false;
    update();
    if(document.activeElement!==source && !document.activeElement?.closest('.fw-appearance')) focus();
    return true;
  }
  const undo=()=>travel(session.undo), redo=()=>travel(session.redo);
  const dialogs=setupDialogs(tex=>{setDraft(tex,'latex');focus();},()=>description);
  const transfer=attachTransfer({
    field,session,dialogs,installClipboard,notify:shell.notify,onPanelChange:shell.onPanelChange,refresh:render,insert,syncVisual,
    readSelection:()=>readFieldText(field,fieldText,field.selection),
    load:item=>{session.load(item);update();focus();},
  });

  // MathLive coalesces input events. Settling the value on keyup keeps a
  // correction separate from the previous keystroke even at high typing speed.
  field.addEventListener('input',syncVisual);
  field.addEventListener('keyup',syncVisual,true);
  field.addEventListener('selection-change',()=>{
    if(painting || lastValue!==field.value) return;
    // A real space after a symbol can leave the LaTeX string unchanged.
    // In that case the selection belongs to the new edit, not its Undo entry.
    if(fieldText?.runs.length && readFieldText(field,fieldText).signature!==fieldText.signature) return;
    session.select(field.selection);
  });
  const focusTabs=setupPalette(insert);
  attachControls({field,source,focus,focusTabs,undo,redo,copy:transfer.copy,
    notify:shell.notify,getPanel:shell.getPanel,updateOverflow});
  source.addEventListener('focus',showWarning);
  field.addEventListener('focus',()=>requestAnimationFrame(showWarning));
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
    wholeRevision=event.inputType?.startsWith('insert') && source.value &&
      source.selectionStart===0 && source.selectionEnd===source.value.length ? session.revision : null;
  });
  source.addEventListener('input',()=>{
    const replaceAll=wholeRevision===session.revision;
    wholeRevision=null;
    session.edit(source.value,false,session.current.view,'',replaceAll);
    update();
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
  $('original').onclick=()=>{
    session.selectFormat('auto');
    render();
    source.focus();
  };
  $('reinterpret').onclick=()=>{
    session.edit(session.current.draft.source);
    update();
    source.focus();
  };
  $('restore').onclick=()=>travel(session.restore);
  $('clear').onclick=()=>{
    session.clear();
    update();
    focus();
  };
  render();
  focus();
  return Object.freeze({
    getDraft,getDraftKey,setDraft,setTree,setViewFormat,undo,redo,focus,
    bindDraftContext,
    getAppearance:session.getAppearance,
    // Extra warning lines must not scroll the next style button out of reach.
    setAppearance(options) {session.setAppearance(options);update(true,false);},
    exportFormula:format=>exportDraft(session.current.draft,format),
    onChange(fn) {listeners.add(fn);return ()=>listeners.delete(fn);},
    getTarget:transfer.getTarget,setTarget:transfer.setTarget,
    setPasteReader:transfer.setPasteReader,setCopyProvider:transfer.setCopyProvider,
    ...shell,
  });
}
