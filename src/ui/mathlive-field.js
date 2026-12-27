import { MathfieldElement } from 'mathlive';
import { editableText, makeDraft, maxVisualMatrixCells, unique } from './model.js';
import { linkDescription } from './description.js';
import { observeOverflow } from './overflow.js';
import { installFieldAppearance, toField, fromField } from './appearance.js';
import { readFieldText, readExpandedFieldText } from './field-text.js';

export function mountMathField(container, {notify,atLimit}) {
  MathfieldElement.fontsDirectory=null;
  MathfieldElement.soundsDirectory=null;
  MathfieldElement.locale='ru';
  const field=new MathfieldElement({mathVirtualKeyboardPolicy:'manual',maxMatrixCols:maxVisualMatrixCells});
  field.id='editor';
  field.setAttribute('aria-label','Формула');
  container.append(field);
  field.menuItems=[];
  field.smartFence=true;
  const setDescription=linkDescription(field);
  const setFieldAppearance=installFieldAppearance(field);
  const sink=field.shadowRoot?.querySelector('[part~="keyboard-sink"]');
  let painting=false, lastValue='', fieldText=null, pendingShortcut=false, warning='';
  // При попытке добавить столбец к уже полной строке MathLive отклоняет
  // команду до события input. Различаем отказ во вставке и край курсора.
  let atColumnLimit=false;
  field.addEventListener('beforeinput',event=>{
    if(event.inputType!=='insertText' ||
        !atLimit(field.maxMatrixCols)) return;
    atColumnLimit=true;
    queueMicrotask(()=>{atColumnLimit=false;});
  });
  field.addEventListener('announce',event=>{
    if(atColumnLimit && event.detail?.command==='plonk')
      notify(`Достигнут предел столбцов на холсте — ${maxVisualMatrixCells}. Продолжите в строке ввода.`,'warning');
  });
  function focus() {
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

  function mirror(value) {
    if(sink && sink.textContent!==value) sink.textContent=value;
  }

  function show(preview,selection,verify) {
    painting=true;
    warning='';
    let projected='',checked=null;
    try {
      // Only core-generated LaTeX reaches the renderer. The original source
      // (including XML, pasted text and unsupported commands) stays in the model.
      field.disabled=false;
      projected=toField(preview??'');
      replaceExpression(projected);
      if (field.errors.length) throw Error();
      if(preview!==null && verify) {
        checked=readFieldText(field,null,null,projected);
        const expanded=readExpandedFieldText(field,projected,checked);
        if(expanded===null || !verify(fromField(expanded))) {
          replaceExpression('');
          field.disabled=true;
          warning=expanded===null
            ? 'Не удалось сверить подписи ячеек матрицы. Правьте запись в строке ввода.'
            : 'Визуальное поле меняет ячейки матрицы. Правьте запись в строке ввода.';
          return;
        }
      }
      if(selection && selection.ranges.every(r=>r.every(offset=>offset>=0 && offset<=field.lastOffset))) {
        // MathLive can still report focus shortly after Alt+2. Its selection
        // setter would then select the native sink contents and steal focus
        // from the textarea. Pre-fill the mirror so no native selection moves.
        if(document.activeElement!==field) mirror(field.getValue(selection,'latex-expanded'));
        field.selection=selection;
      }
      field.disabled=preview===null;
    } catch {
      replaceExpression('');
      field.disabled=true;
      warning='Эта формула не отображается в визуальном поле. Правьте её в строке ввода.';
    } finally {
      // MathLive mirrors the selection only when the field has focus.
      // Silent setValue also bypasses this mirror. Keep the actual textbox
      // value consistent after loading, clearing or travelling in history.
      mirror(field.selectionIsCollapsed?'':field.getValue(field.selection,'latex-expanded'));
      fieldText=checked && !field.disabled ? checked : readFieldText(field,null,null,projected);
      lastValue=fieldText.latex;
      painting=false;
    }
  }

  function read() {
    if(painting) return;
    const next=readFieldText(field,fieldText);
    if(lastValue===next.latex && (fieldText?.signature??'')===(next.signature??'')) return;
    fieldText=next;
    lastValue=next.latex;
    pendingShortcut=true;
    warning='';
    return {source:next.source,warning:next.warning,selection:field.selection};
  }
  function insert(latex,template=null) {
    if(field.disabled) return notify('Сначала завершите правку в строке ввода.','warning');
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
          return notify('Проверьте выделенный текст в строке ввода перед применением шаблона.','warning');
        }
      }
    }
    mathTyping();
    field.insert(toField(latex),{mode:'math',format:'latex',focus:true,selectionMode:'placeholder'});
  }

  function listen({input,select,start,end}) {
    // Capture before the sink deletes a selection. On completion wait for
    // the sink's own compositionend handler to commit the candidate.
    field.addEventListener('compositionstart',start,true);
    field.addEventListener('compositionend',event=>end(event.data===''));
    field.addEventListener('input',event=>{
      if(event.composedPath()[0]===field) input();
    });
    // The field coalesces input events. Settle each keystroke on keyup.
    field.addEventListener('keyup',input,true);
    field.addEventListener('selection-change',()=>{
      if(painting || lastValue!==field.value) return;
      // A real space after a symbol can leave the LaTeX string unchanged.
      if(fieldText?.runs.length && readFieldText(field,fieldText).signature!==fieldText.signature) return;
      select(field.selection);
    });
  }

  function selectionKind() {
    const {ranges}=field.selection;
    if(ranges.length===1 && Math.min(...ranges[0])===0 && Math.max(...ranges[0])===field.lastOffset) return 'all';
    return field.selectionIsCollapsed?'caret':'fragment';
  }
  function positionNotice() {
    const selected=field.getValue(field.selection,'latex');
    return selected.includes('\\placeholder')?'Выбрано пустое поле. Позиция '+field.position+'.':
      selected?'Выделен фрагмент.':'Позиция '+field.position+' из '+field.lastOffset+'.';
  }

  return {
    show,read,listen,focus,insert,selectionKind,positionNotice,
    readSelection(warnings) {
      const fragment=readFieldText(field,fieldText,field.selection);
      return makeDraft(fromField(fragment.source),'mathlive',{warnings:unique(warnings,fragment.warning)},true);
    },
    element:field, transferNodes:[field,sink].filter(Boolean),
    describe:setDescription, setAppearance:setFieldAppearance,
    updateOverflow:observeOverflow(field,container),
    get disabled() {return field.disabled;},
    get empty() {return !lastValue;},
    get warning() {return warning;},
  };
}
