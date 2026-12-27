import { makeDraft, prepareCopy, targets, unique } from './model.js';
import { decorate, fromField } from './appearance.js';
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

// Произвольный текст расширения не должен попасть в сообщение об успехе,
// диалог подтверждения или сообщение об ошибке. Сохраняем требование проверки.
function externalCopy(fn) {
  return (tree,target)=>{
    try {
      const result=fn(tree,target);
      if(result==null) return null;
      const {text,format,warnings,hint}=result;
      if(!Array.isArray(warnings) || warnings.some(w=>typeof w!=='string')) throw Error();
      return {text,format,target:result.target,
        warnings:warnings.length?['Обработчик копирования сообщил о возможных потерях. Сверьте запись с исходником.']:[],
        ...(hint ? {hint:'Проверьте вставку.'} : {})};
    } catch {
      throw Error('Обработчик не смог подготовить формулу для копирования.');
    }
  };
}

export function attachTransfer({field,session,dialogs,notify,refresh,load,insert,syncVisual,readSelection,onPanelChange,installClipboard}) {
  const selector=document.getElementById('target');
  const copyButton=document.getElementById('copy');
  const sink=field.shadowRoot?.querySelector('[part~="keyboard-sink"]');
  let provider=null, reader=null, operation=0;
  installClipboard?.({
    setCopyProvider(fn) {provider=fn;},
    setPasteReader(fn) {reader=fn;},
  });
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

  function wholeSelection() {
    const ranges=field.selection.ranges;
    return ranges.length===1 && Math.min(...ranges[0])===0 && Math.max(...ranges[0])===field.lastOffset;
  }
  function forCopy(allowSelection) {
    const {draft}=session.current;
    if(!draft.ready) throw Error(draft.error || 'Сначала введите формулу.');
    const partial=allowSelection && !field.selectionIsCollapsed && !wholeSelection();
    const fragment=partial && readSelection();
    const item=partial ? decorate(makeDraft(fromField(fragment.source),'mathlive',{
      warnings:unique(draft.provenance??[],draft.previewWarnings,fragment.warning),
    },true), draft.appearance) : draft;
    if(!item.ready) throw Error('Выделите фрагмент целиком, вместе с его аргументами.');
    const result=prepareCopy(item,selector.value,provider);
    const details=unique(result.warnings,result.advisory,item.advisory?.split('\n'));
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
  async function write(result,revision,request) {
    if(request!==operation) return;
    if(session.revision!==revision) {
      notify('Формула изменилась. Скопируйте её заново.','warning');
      return;
    }
    try {
      await navigator.clipboard.writeText(result.text);
      if(request===operation && session.revision===revision && !document.querySelector?.('dialog[open]')) success(result);
    } catch {
      if(request!==operation || session.revision!==revision || document.querySelector?.('dialog[open]')) return;
      dialogs.copyDialog({
        title:'Копирование · '+targets[result.target], text:result.text, warnings:result.details,
        message:'Браузер не разрешил копирование. Скопируйте выделенный текст клавишами Ctrl + C.',
      });
    }
  }
  function copy(event) {
    const request=++operation;
    // Успех прошлой команды не должен оставаться над сообщением об отказе.
    notify('');
    try {
      syncVisual();
      const result=forCopy(true);
      const revision=session.revision;
      if(result.warnings.length) {
        dialogs.copyDialog({
          title:'Проверьте перед копированием',warnings:result.details,text:result.text,
          message:'Запись для '+targets[result.target]+'. Исходник останется в редакторе.',
          confirm:()=>write(result,revision,request),
        });
      } else if(event?.clipboardData) {
        event.clipboardData.clearData();
        event.clipboardData.setData('text/plain',result.text);
        success(result);
      } else {
        write(result,revision,request);
      }
    } catch(error) {
      notify(error.message,'error');
    }
  }

  function paste(data) {
    operation++;
    try {
      if(!data) throw Error('Не удалось прочитать формулу. Вставьте запись в строку ввода.');
      const incoming=reader?.(data);
      const source=incoming?.source??data.getData('text/plain');
      if(!source?.trim() && !incoming?.tree) {
        throw Error('В буфере нет текстовой записи формулы. Изображения и файлы не поддерживаются.');
      }
      const {draft}=session.current;
      const item=makeDraft(source,incoming?.format??'auto',{
        tree:incoming?.tree, warnings:incoming?.warnings, context:draft.context,
      });
      if(!item.ready) throw Error(item.error || 'Не удалось прочитать формулу.');
      if(!draft.source || wholeSelection()) {
        load(item);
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
  for(const node of [field,sink].filter(Boolean)) {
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
  copyButton.onclick=()=>copy();
  return {
    copy, forCopy,
    getTarget:()=>selector.value, setTarget,
    setPasteReader(fn) {reader=fn;},
    setCopyProvider(fn) {provider=fn==null?null:externalCopy(fn); refresh();},
  };
}
