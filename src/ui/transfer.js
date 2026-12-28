import { lossReview } from './loss-review.js';
import { readFormulaMessage } from '../core/records.js';
import { makeDraft, prepareCopy, targets, unique } from './model.js';
import { decorate } from './appearance.js';
import { resultKinds } from '../core/result.js';

import { prepareCommon, writeCommon, fillCopyEvent } from './common-copy.js';

const key='formulaweave.copy-target';
const isTarget = target => target==='original' || Object.hasOwn(targets,target);
const storedTarget = () => {
  try {
    const value=localStorage.getItem(key);
    if(isTarget(value)) return value;
  } catch { /* A sandbox may block storage. Preferences remain usable this session. */ }
  return 'word';
};

export function attachTransfer({field,session,dialogs,notify,refresh,load,insert,checkpoint,onPanelChange}) {
  const selector=document.getElementById('target');
  let provider=null, reader=null, operation=0;
  let destination=storedTarget();
  selector.value=destination;
  onPanelChange?.(()=>{operation++;});
  function setTarget(target) {
    if(!isTarget(target)) throw Error('Выберите цель копирования.');
    if(destination!==target) {
      operation++;
      if(document.getElementById('notice-frame')?.classList.contains('copy-result')) notify('');
    }
    destination=target;
    selector.value=target;
    try { localStorage.setItem(key,target); } catch { /* Storage is optional. */ }
    refresh();
  }
  selector.onchange=()=>setTarget(selector.value);

  function forCopy(allowSelection,explicit=false) {
    const {draft}=session.current;
    if(!draft.ready) throw Error(draft.error || 'Сначала введите формулу.');
    const partial=allowSelection && field.selectionKind()==='fragment';
    if(explicit && selector.value==='original') {
      if(partial) throw Error('Для точной копии выделите нужный текст в исходнике и нажмите Ctrl + C.');
      const base=draft.appearance?.base ?? draft;
      const source=base.source;
      if(!source) throw Error('У формулы нет текстового исходника.');
      const warnings=[];
      if(allowSelection) {
        let matches=false;
        try {
          const check=makeDraft(source,base.format);
          matches=check.ready && JSON.stringify(check.tree)===JSON.stringify(base.tree);
        } catch { /* The imported text may be a caption, not mathematical notation. */ }
        if(!matches) warnings.push('Исходная запись не воспроизводит показанную формулу. Проверьте текст перед копированием.');
      }
      return {text:source,target:'original',label:'Исходник',warnings,details:warnings};
    }
    const item=partial ? decorate(field.readSelection(
      unique(draft.provenance??[],draft.previewWarnings)
    ),draft.appearance) : draft;
    if(!item.ready) throw Error('Выделите фрагмент целиком, вместе с его аргументами.');
    const result=explicit ? prepareCopy(item,selector.value,provider) : prepareCommon(item,provider);
    const details=unique(result.warnings,result.advisory,item.advisory?.split('\n'));
    if(allowSelection) {
      for(const route of result.routes ?? [result]) {
        for(const {fragment,reason} of lossReview(item,route)) details.push(fragment+'. '+reason);
      }
    }
    const label=explicit ? targets[result.target] : result.html ? 'Текст и MathML' : 'Текст';
    return { ...result, partial, label, details:unique(details) };
  }
  function success(result,mode) {
    if(result.routes || result.target==='original') {
      const copied=result.partial?'Фрагмент скопирован':result.routes?'Формула скопирована':'Исходник скопирован';
      const kind=result.routes ? mode==='both'?' · Текст и MathML':' · Только текст' : '';
      notify(copied+kind+(result.advisory?' · '+result.advisory:''),'success',{
        untilPanelChange:true,copyAdvice:!!result.advisory,
      });
      return;
    }
    const text=result.outcome.expected.kind===resultKinds.text.kind;
    const copied=result.partial?'Фрагмент скопирован':text?'Текст скопирован':'Формула скопирована';
    const hint=result.hint?' · '+result.hint:'';
    const destination=(text?' · ':' для ')+targets[result.target];
    notify(copied+destination+hint,'success',{
      untilPanelChange:true,copyAdvice:!!result.advisory,
    });
  }
  async function write(result,isCurrent,request) {
    if(request!==operation) return;
    if(!isCurrent()) {
      notify('Формула изменилась. Скопируйте её заново.','warning');
      return;
    }
    try {
      const mode=await writeCommon(result,navigator.clipboard);
      if(request===operation && isCurrent() && !document.querySelector?.('dialog[open]')) success(result,mode);
    } catch {
      if(request!==operation || !isCurrent() || document.querySelector?.('dialog[open]')) return;
      manual(result);
    }
  }
  function manual(result) {
    dialogs.copyDialog({
      title:'Копирование · '+(result.routes?'Текст':result.label),text:result.text,warnings:result.details,
      message:'Браузер не разрешил копирование. Скопируйте выделенный текст клавишами Ctrl + C.',
    });
  }
  function copy(event,explicit=false) {
    if(event && (event.type!=='copy' || event.defaultPrevented || !event.cancelable ||
        !event.clipboardData || event.clipboardData.types.length)) return;
    if(session.composing) return;
    const request=++operation;
    // Успех прошлой команды не должен оставаться над сообщением об отказе.
    notify('');
    try {
      const isCurrent=checkpoint();
      const result=forCopy(true,explicit);
      if(result.warnings.length) {
        if(event) intercept(event);
        dialogs.copyDialog({
          title:'Проверьте перед копированием',warnings:result.details,text:result.text,
          message:'Копирование · '+result.label+'. Исходник останется в редакторе.',
          confirm:()=>write(result,isCurrent,request),
        });
      } else if(event) {
        let mode;
        try {mode=fillCopyEvent(event,result);}
        catch {
          intercept(event);
          manual(result);
          return;
        }
        if(!mode) return;
        event.stopImmediatePropagation();
        success(result,mode);
      } else {
        write(result,isCurrent,request);
      }
    } catch(error) {
      if(event) intercept(event);
      notify(error.message,'error');
    }
  }

  function paste(data) {
    if(session.composing) return;
    operation++;
    try {
      if(!data) throw Error('Не удалось прочитать формулу. Вставьте запись в строку ввода.');
      const message=reader?.(data);
      const incoming=message==null ? null : readFormulaMessage(message);
      const source=incoming?.source??data.getData('text/plain');
      if(!source?.trim() && !incoming?.tree) {
        throw Error('В буфере нет текстовой записи формулы. Изображения и файлы не поддерживаются.');
      }
      const {draft,inputFormat}=session.current;
      const whole=!draft.source || field.selectionKind()==='all';
      const input=incoming?.format ?? (whole ? inputFormat ?? 'auto' : 'auto');
      const item=makeDraft(source,input,{
        tree:incoming?.tree, warnings:incoming?.warnings, context:draft.context,
      });
      if(!item.ready) throw Error(item.error || 'Не удалось прочитать формулу.');
      if(whole) {
        load(item,!incoming && input==='auto',!incoming && input!=='auto'?input:undefined);
      } else {
        // A fragment must pass through MathLive. Do not silently flatten a native
        // equation with additional metadata, or insert a lossy preview.
        if (incoming?.tree || item.warnings.length || item.previewWarnings.length || !item.preview) {
          throw Error('Для вставки без потерь выделите всю текущую формулу или очистите поле.');
        }
        insert(item.preview);
      }
    } catch(error) {
      notify(error.message,'error');
    }
  }

  function intercept(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  for(const node of field.transferNodes) {
    node.addEventListener('copy',event=>{
      copy(event);
    },true);
    node.addEventListener('paste',event=>{
      intercept(event);
      paste(event.clipboardData);
    },true);
    node.addEventListener('drop',event=>{
      intercept(event);
      paste(event.dataTransfer);
    },true);
    node.addEventListener('dragover',intercept,true);
    node.addEventListener('beforeinput',event=>{
      if(/^(?:insertFromPaste|insertFromDrop)/.test(event.inputType)) intercept(event);
    },true);
  }
  return {
    copy, forCopy,
    getTarget:()=>selector.value, setTarget,
    setPasteReader(fn) {reader=fn;},
    setCopyProvider(fn) {provider=fn; refresh();},
  };
}
