import { searchPalette } from './palette.js';

const $=id=>document.getElementById(id);
const storage='formulaweave.latex-assist';
const standard=searchPalette('').flatMap(({tex,latex,name})=>{
  const args=[];
  const body=latex.replace(/#[0?]/g,(_,at)=>{args.push(at-2*args.length);return '';});
  return tex.filter(word=>/^[a-zA-Z]+$/.test(word)).map(word=>({word,name,body,args}));
});

function escaped(text,i) {
  let odd=false;
  while(text[--i]==='\\') odd=!odd;
  return odd;
}
function dictionary(text) {
  const commands=new Map(standard.map(item=>[item.word,item]));
  if(typeof text!=='string' || text.length>4096) throw Error('Для сокращений доступно 4096 знаков.');
  for(const line of text.split('\n')) {
    if(!line.trim()) continue;
    const match=/^\s*([a-zA-Z]{1,32})\s*=\s*(.+?)\s*$/.exec(line);
    if(!match || !match[2].trim()) throw Error('Укажите латинское имя до 32 букв, знак = и шаблон.');
    const [,word,body]=match;
    if(commands.has(word)) throw Error('Имя '+word+' уже занято. Выберите другое.');
    const args=[];
    for(const {index} of body.matchAll(/\{\}/g)) if(!escaped(body,index)) args.push(index+1);
    commands.set(word,{word,body,args,name:'Личный шаблон'});
  }
  return [...commands.values()];
}

// Match only delimiters touching the caret, ignoring escaped TeX symbols.
function brackets(text,caret) {
  const open='({[',close=')}]';
  const at=i=>(open+close).includes(text[i]) && !escaped(text,i);
  const start=at(caret-1)?caret-1:caret;
  if(!at(start)) return;
  const forward=open.includes(text[start]), stack=[];
  const from=forward?open:close,to=forward?close:open;
  for(let i=start;i>=0 && i<text.length;i+=forward?1:-1) {
    if(!at(i)) continue;
    const kind=from.indexOf(text[i]);
    if(kind>=0) stack.push(to[kind]);
    else if(stack.pop()!==text[i]) return;
    if(!stack.length) return forward?[start,i]:[i,start];
  }
}

export function attachLatexAssist(source,format,commit,notify) {
  const hints=$('latexHints'),pair=$('latexPair');
  let enabled=true,text='',commands=standard;
  try {
    const saved=JSON.parse(localStorage.getItem(storage));
    if(typeof saved?.enabled==='boolean') {
      commands=dictionary(saved.text);
      enabled=saved.enabled;
      text=saved.text;
    }
  } catch { /* Optional, untrusted local preferences. */ }

  function settings() {
    const toggle=$('latexEnabled'), snippets=$('latexSnippets');
    toggle.checked=enabled;
    snippets.value=text;
    toggle.onchange=snippets.oninput=()=>{
      snippets.setCustomValidity('');
      $('latexSave').dataset.pending='true';
    };
    $('latexSave').onclick=()=>{
      try {commands=dictionary(snippets.value);}
      catch(error) {
        snippets.setCustomValidity(error.message);
        return snippets.reportValidity();
      }
      enabled=toggle.checked;
      text=snippets.value;
      delete $('latexSave').dataset.pending;
      if ($('workspaceSave')?.dataset.pending) {
        $('workspaceOptions').open=true;
        $('workspaceMode').focus();
      } else $('dialog').close();
      try {localStorage.setItem(storage,JSON.stringify({enabled,text}));}
      catch {notify('Настройки LaTeX действуют до закрытия редактора.','warning');}
    };
  }

  let pending=null,index=0,stops=[],slot=0,composing=false;
  function dismiss() {
    pending=null;
    hints.hidden=true;
    source.removeAttribute('aria-activedescendant');
    hints.replaceChildren();
  }
  function reset() {
    dismiss();
    stops=[];
    pair.hidden=true;
    pair.replaceChildren();
  }
  function active() {
    return enabled && !composing && document.activeElement===source &&
      (format.value==='latex' || format.value==='auto' && !/^\s*</.test(source.value)) &&
      source.selectionStart===source.selectionEnd;
  }
  function align() {
    if(pair.hidden) return;
    pair.style.width=source.clientWidth+'px';
    pair.scrollTop=source.scrollTop;
    pair.scrollLeft=source.scrollLeft;
  }
  new ResizeObserver(align).observe(source);
  source.addEventListener('scroll',align);
  function highlight() {
    if(!active()) return reset();
    const value=source.value, caret=source.selectionStart;
    if(pending && (pending.end!==caret || pending.value!==value)) dismiss();
    const match=brackets(value,caret);
    pair.hidden=!match;
    pair.replaceChildren();
    if(!match) return;
    const [a,b]=match;
    const mark=i=>{
      const node=document.createElement('mark');
      node.textContent=value[i];
      return node;
    };
    pair.append(value.slice(0,a),mark(a),value.slice(a+1,b),mark(b),value.slice(b+1));
    align();
  }
  source.addEventListener('selectionchange',highlight);
  source.addEventListener('focus',highlight);
  source.addEventListener('blur',reset);
  source.addEventListener('compositionstart',()=>{composing=true;reset();});
  source.addEventListener('compositionend',()=>{composing=false;});

  // Positions belong to this interaction only. Nested templates replace
  // their parent's current stop and leave the following arguments intact.
  function shift(delta) {
    if(!stops.length) return;
    stops[slot].end+=delta;
    for(let i=slot+1;i<stops.length;i++) {
      stops[i].start+=delta;
      stops[i].end+=delta;
    }
  }
  function move(i) {
    slot=i;
    const at=stops[i].end;
    source.setSelectionRange(at,at);
  }
  function accept(i) {
    if(!pending || !active() || pending.value!==source.value ||
       pending.end!==source.selectionStart) return reset();
    const {start,end,items}=pending;
    const {body,args}=items[i];
    dismiss();
    if(body===source.value.slice(start,end)) return;
    source.setRangeText(body,start,end,'end');
    shift(body.length-(end-start));
    if(args.length) {
      const positions=args.map(at=>({start:start+at,end:start+at}));
      // A template entered after the final stop of its predecessor owns
      // its own exit. Nested arguments still lead into the outer template.
      if((!stops.length || slot === stops.length-1) && args.at(-1)!==body.length) {
        positions.push({start:start+body.length,end:start+body.length});
      }
      if(stops.length) stops.splice(slot,1,...positions);
      else {stops=positions;slot=0;}
      move(slot);
    }
    commit();
    highlight();
  }
  function select(i) {
    hints.children[index]?.setAttribute('aria-selected','false');
    index=i;
    const option=hints.children[i];
    option.setAttribute('aria-selected','true');
    source.setAttribute('aria-activedescendant',option.id);
    option.scrollIntoView({block:'nearest'});
  }
  function input(event) {
    dismiss();
    if(!active() || event.isComposing || !['insertText','deleteContentBackward'].includes(event.inputType)) return reset();
    const value=source.value,end=source.selectionEnd;
    if(stops.length) {
      const current=stops[slot];
      if(end<current.start) stops=[];
      else shift(end-current.end);
    }
    if(/[a-zA-Z]/.test(value[end]??'')) return;
    const match=/\\([A-Za-z]{1,32})$/.exec(value.slice(Math.max(0,end-33),end));
    if(!match) return;
    const start=end-match[0].length, prefix=match[1];
    if(escaped(value,start)) return;
    const items=commands.filter(({word})=>word.startsWith(prefix))
      .sort((a,b)=>Number(b.word===prefix)-Number(a.word===prefix));
    if(!items.length || items.length===1 && items[0].body===match[0]) return;
    pending={value,start,end,items};
    hints.replaceChildren(...items.map(({word,body,name},i)=>{
      const option=document.createElement('div');
      option.id='latexHint'+i;
      option.setAttribute('role','option');
      option.setAttribute('aria-selected','false');
      option.textContent='\\'+word+' · '+name+(body==='\\'+word?'':'  '+body);
      option.onpointerdown=event=>event.preventDefault();
      option.onclick=()=>accept(i);
      return option;
    }));
    hints.hidden=false;
    select(0);
  }
  source.addEventListener('beforeinput',()=>{
    if(stops.length && (source.selectionStart!==stops[slot].end || !active())) stops=[];
  });
  function handle(event) {
    if(!active() || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.keyCode===229) return false;
    const key=event.key;
    if(stops.length && source.selectionStart!==stops[slot].end) stops=[];
    if(pending && (pending.end!==source.selectionStart || pending.value!==source.value)) dismiss();
    if(pending && !event.shiftKey && key==='Enter') accept(index);
    else if(pending && !event.shiftKey && (key==='ArrowUp'||key==='ArrowDown')) {
      const n=pending.items.length;
      select((index+n+(key==='ArrowUp'?-1:1))%n);
    } else if(pending && key==='Escape') dismiss();
    else if(key==='Tab' && stops.length) {
      dismiss();
      const next=slot+(event.shiftKey?-1:1);
      if(!stops[next]) {stops=[];return false;}
      move(next);
    } else return false;
    return true;
  }
  return {settings,input,handle,reset};
}
