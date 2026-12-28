import { parseFormula, serializeFormula } from '../core/index.js';
import { blank } from '../core/tree.js';
import { importWarnings, wordWarnings } from '../core/result-messages.js';
import { describe } from './description.js';

function brief(text) {
  const chars=Array.from(text.replace(/\s+/g,' '));
  return chars.length>72 ? chars.slice(0,71).join('')+'…' : chars.join('');
}

function sample(node) {
  try {return brief(serializeFormula(node,'latex').text);}
  catch {return brief(describe(node));}
}

// Находим первое различие внутри соответствующих частей. Не связываем
// элементы по индексу после изменения длины строки или размера сетки.
function change(before,after,ignoresColor) {
  if(before===after || before==null && after==null) return;
  if(!before || !after || typeof before!=='object' || typeof after!=='object') return true;
  // Match sameTree in the core. Linear formats report color separately and
  // a color-only wrapper must not hide a change in a later argument.
  if(ignoresColor && before.type==='style' && before.color) {
    if(!before.variant) return change(before.body,after,true);
    before={...before,color:null};
  }
  if(before.type!==after.type) return before.type && after.type ? [before,after] : true;
  if(Array.isArray(after) && (!Array.isArray(before) || before.length!==after.length)) return true;
  for(const key of Object.keys(after)) {
    const diff=change(before[key],after[key],ignoresColor);
    if(diff) return diff===true && after.type ? [before,after] : diff;
  }
}

// Только проверенное дерево текущего фрагмента. Запись приложения-получателя
// неизвестна, поэтому местное сравнение и возможные последствия разделены.
export function lossReview(draft,output,projection,view) {
  const items=[];
  if(!draft.ready || !output) return items;
  const {target,warnings}=output;
  const docs=target==='docs', word=target==='word';
  const projected=projection?.derived && projection.warnings.length;
  if(!warnings.length && !output.advisory && !draft.detachedAdvice && !projected) return items;
  const linear=format=>['ascii','unicodemath'].includes(format);
  let matrix=0;
  function add(kind,fragment,reason) {
    if(items.length<6) items.push({kind,fragment,reason});
  }
  function visit(node,next=[]) {
    if(!node || items.length>=6) return;
    if(node.type==='row') {
      // Сосед показывает начало следующей записи, но не её границу.
      let right=next;
      const following=[];
      for(let i=node.children.length-1;i>=0;i--) {
        following[i]=right;
        if(!blank(node.children[i])) right=[node.children[i],...right.slice(0,3)];
      }
      node.children.forEach((child,i)=>visit(child,following[i]));
      return;
    }
    if(node.type==='nary' || node.type==='function') {
      const [name,part]=node.type==='function' ? ['имени функции','аргумент может оказаться вне функции'] :
        node.operator==='∑' ? ['знака суммы','слагаемое может оказаться вне суммы'] :
        node.operator==='∏' ? ['знака произведения','множитель может оказаться вне произведения'] :
        ['∫','∮'].includes(node.operator) ? ['знака интеграла','подынтегральное выражение может оказаться вне интеграла'] :
        ['знака оператора','выражение может отделиться от знака оператора'];
      if(blank(node.body)) {
        if(next.length && (draft.detachedAdvice || output.advisory)) {
          add('detached',sample(node)+', затем '+sample({type:'row',children:next.slice(0,3)})+(next.length>3?'…':''),'После '+name+' соседняя часть записана отдельно. Сверьте границы перед заменой аргумента.');
        }
      } else if(docs && output.advisory) add('scope',sample(node),'В Google Документах '+part+'.');
    }
    if(node.type==='matrix') {
      if(node.layout==='matrix') {
        const label='Матрица '+(++matrix);
        let empty=false;
        node.rows.forEach((row,i)=>row.forEach((cell,j)=>{
          if(blank(cell)) {
            empty=true;
            add('matrix',label+', строка '+(i+1)+', столбец '+(j+1),'Пустая ячейка может исчезнуть при повторной правке. Сверьте положение соседних элементов.');
          }
        }));
        if(docs && !empty) add('matrix',label+' · '+sample(node),'В Google Документах строки и столбцы могут сместиться.');
      }
      for(const row of node.rows) for(const cell of row) visit(cell);
      return;
    }
    if(node.type==='style') {
      if(node.color && (docs || linear(target) || projected && linear(view))) {
        const where=linear(target)?'В копии цвет не сохранится.':
          docs?'Google Документы могут изменить цвет.':'В строке ввода цвет не сохранится.';
        add('style',sample(node.body)+' · '+node.color,where);
      }
      if(node.variant?.includes('bold') && (docs || word || warnings.includes(importWarnings.bold))) {
        add('style',sample(node.body),docs?'Google Документы могут убрать жирное начертание.':
          word?'Word может заменить жирное начертание жирным курсивом.':'Сверьте восстановленное жирное начертание с оригиналом.');
      }
      visit(node.body,next);
      return;
    }
    if(node.type==='fence' && node.left==='(' && node.right===')' && node.body.type==='fraction' && node.body.bar==='noBar' &&
        (docs || warnings.includes(importWarnings.binomial) || target==='ascii')) {
      add('binomial',sample(node),'Вместо биномиального коэффициента может появиться дробь с чертой. Сверьте и скобки.');
    }
    if(node.type==='symbol' && node.value==='∗' && warnings.includes(wordWarnings.asterisk)) {
      add('asterisk','∗','Word может заменить математический знак обычной звёздочкой *.');
    }
    if(node.type==='accent' && word && warnings.includes(wordWarnings.accent)) {
      add('accent',sample(node),'В Word знак над или под выражением может выглядеть иначе.');
    }
    switch(node.type) {
      case 'fraction': visit(node.numerator); visit(node.denominator); break;
      case 'root': visit(node.degree); visit(node.body); break;
      case 'script': visit(node.base); visit(node.sub); visit(node.sup); break;
      case 'nary': visit(node.sub); visit(node.sup); visit(node.body); break;
      case 'function': visit(node.name); visit(node.body); break;
      case 'accent': case 'fence': case 'enclosure': visit(node.body); break;
    }
  }
  visit(draft.tree);
  function compare(result,format,label) {
    if(items.length>=6 || !result?.warnings.includes(importWarnings.structure)) return;
    try {
      const parsed=parseFormula(result.text,format).tree;
      const diff=change(draft.tree,parsed,linear(format));
      if(!diff) return;
      const [before,after]=diff===true ? [draft.tree,parsed] : diff;
      add('structure',sample(before),label+' после повторного разбора получилось «'+brief(describe(after))+'».');
    } catch { /* Сохраняем предупреждение преобразователя без предположений о результате. */ }
  }
  compare(output,output.format,'В подготовленной копии');
  if(projected && view!==output.format) compare(projection,view,'В строке ввода');
  return items;
}

export function showLossReview(items,canSelect) {
  const list=document.getElementById('lossItems');
  const announcement=document.getElementById('lossAnnouncement');
  const first=items[0];
  const message=first ? first.fragment+'. '+first.reason : '';
  if(announcement.textContent!==message) announcement.textContent=message;
  list.replaceChildren(...items.map(({kind,fragment,reason})=>{
    const row=document.createElement('li'), mark=document.createElement('mark');
    row.dataset.kind=kind;
    mark.textContent=fragment;
    row.append(mark,' '+reason);
    return row;
  }));
  document.getElementById('lossSource').disabled=!canSelect;
  document.getElementById('lossReview').hidden=!first;
}
