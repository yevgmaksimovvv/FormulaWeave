import { lossReview } from './loss-review.js';
import { readFormulaMessage } from '../core/records.js';
import { makeDraft, prepareCopy, targets, unique } from './model.js';
import { decorate } from './appearance.js';
import { resultKinds } from '../core/result.js';

const key='formulaweave.copy-target';
const isTarget = target => Object.hasOwn(targets,target);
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

  function forCopy(allowSelection) {
    const {draft}=session.current;
    if(!draft.ready) throw Error(draft.error || 'Сначала введите формулу.');
    const partial=allowSelection && field.selectionKind()==='fragment';
    const item=partial ? decorate(field.readSelection(
      unique(draft.provenance??[],draft.previewWarnings)
    ),draft.appearance) : draft;
    if(!item.ready) throw Error('Выделите фрагмент целиком, вместе с его аргументами.');
    const result=prepareCopy(item,selector.value,provider);
    const details=unique(result.warnings,result.advisory,item.advisory?.split('\n'));
    if(allowSelection) {
      for(const {fragment,reason} of lossReview(item,result)) details.push(fragment+'. '+reason);
    }
    return { ...result, partial, details };
  }
  function success(result) {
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
      await navigator.clipboard.writeText(result.text);
      if(request===operation && isCurrent() && !document.querySelector?.('dialog[open]')) success(result);
    } catch {
      if(request!==operation || !isCurrent() || document.querySelector?.('dialog[open]')) return;
      dialogs.copyDialog({
        title:'Копирование · '+targets[result.target], text:result.text, warnings:result.details,
        message:'Браузер не разрешил копирование. Скопируйте выделенный текст клавишами Ctrl + C.',
      });
    }
  }
  function copy(event) {
    if(session.composing) return;
    const request=++operation;
    // Успех прошлой команды не должен оставаться над сообщением об отказе.
    notify('');
    try {
      const isCurrent=checkpoint();
      const result=forCopy(true);
      if(result.warnings.length) {
        dialogs.copyDialog({
          title:'Проверьте перед копированием',warnings:result.details,text:result.text,
          message:'Запись для '+targets[result.target]+'. Исходник останется в редакторе.',
          confirm:()=>write(result,isCurrent,request),
        });
      } else if(event?.clipboardData) {
        event.clipboardData.clearData();
        event.clipboardData.setData('text/plain',result.text);
        success(result);
      } else {
        write(result,isCurrent,request);
      }
    } catch(error) {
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
      intercept(event);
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
