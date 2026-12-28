import { blank, checkTree, fraction, fence, row, symbol } from '../core/tree.js';
import { pairs, closing } from '../core/notation.js';

// Only split an unambiguous sum. Products and indexed bases travel intact.
function split(node) {
  const items = node.type === 'row' ? node.children : [node];
  const terms = [];
  let negative = false, start = 0, operand = false;
  for (const [i,item] of items.entries()) {
    if (item.type === 'row' || blank(item)) return [];
    if (item.type !== 'symbol' || item.kind !== 'operator') {
      operand = true;
    } else if (['+', '−', '-'].includes(item.value)) {
      if (operand) terms.push({start, negative, items:items.slice(start,i)});
      else if (i !== 0 || item.value === '+') return [];
      negative = item.value !== '+';
      start = i + 1;
      operand = false;
    } else if (operand && ['×','·','⋅','*','/','÷'].includes(item.value)) {
      operand = false;
    } else return [];
  }
  if (!operand) return [];
  terms.push({start, negative, items:items.slice(start)});
  return terms;
}

function sum(terms) {
  return row(terms.flatMap(({negative,items},i)=>
    negative || i ? [symbol(negative ? '−' : '+'), ...items] : items));
}

const labels = {numerator:'Числитель', denominator:'Знаменатель', body:'Содержимое',
  degree:'Показатель корня', sub:'Нижний индекс', sup:'Верхний индекс'};

// Paths refer to the original tree, even when removing a term collapses a row.
export function reorderGroups(tree) {
  checkTree(tree, message=>{throw Error(message);});
  const groups = [];
  function visit(node,path,title,argument) {
    if (node.type === 'fence' && (!node.left || pairs.get(node.left) !== node.right) ||
        node.type === 'symbol' && (pairs.has(node.value) || closing.has(node.value))) {
      throw Error('Проверьте парные скобки в формуле.');
    }
    if (argument) groups.push({path,title,node,terms:split(node)});
    function child(next,key,label,editable=true) {
      visit(next,path ? path+'/'+key : key,title+' › '+label,editable);
    }
    if (node.type === 'row') node.children.forEach((v,i)=>child(v,'children/'+i,i+1,false));
    if (node.type === 'matrix') node.rows.forEach((line,i)=>line.forEach((v,j)=>
      child(v,'rows/'+i+'/'+j,'Ячейка '+(i+1)+', '+(j+1))));
    const fields = {fraction:['numerator','denominator'], root:['degree','body'], script:['base','sub','sup'],
      function:['name','body'], nary:['sub','sup','body'], fence:['body'], style:['body'], accent:['body'], enclosure:['body']};
    for (const key of fields[node.type] ?? []) {
      if (node[key]?.type) child(node[key],key,labels[key] ?? (key==='base'?'Основание':'Имя'),!!labels[key]);
    }
  }
  visit(tree,'','Формула',true);
  return groups;
}

function rewrite(tree,path,edit) {
  const parts = path ? path.split('/') : [];
  function copy(node,i) {
    if (i === parts.length) return edit(node);
    const key = parts[i];
    const result = Array.isArray(node) ? node.slice() : {...node};
    result[key] = copy(node[key],i+1);
    return result;
  }
  return copy(tree,0);
}

export function rearrange(tree,{from,term,to,at,wrap}) {
  const groups = reorderGroups(tree);
  const source = groups.find(g=>g.path===from);
  const piece = Number.isInteger(term) && source?.terms[term];
  if (!source || term!==undefined && !piece) throw Error('Выберите целое слагаемое или аргумент.');
  let result;
  if (wrap !== undefined) {
    if (!['fraction','fence'].includes(wrap) || to!==undefined || at!==undefined) throw Error('Выберите одно действие.');
    const enclose = node=>wrap==='fraction' ? fraction(node,symbol('1')) : fence('(',node,')');
    if (!piece) result = rewrite(tree,from,enclose);
    else {
      const terms = source.terms;
      terms[term] = {...piece,items:[enclose(row(piece.items))]};
      result = rewrite(tree,from,()=>sum(terms));
    }
  } else {
    const target = groups.find(g=>g.path===to);
    if (!piece || !target?.terms.length || !Number.isInteger(at) || at<0 || at>target.terms.length) {
      throw Error('Выберите слагаемое и точку между слагаемыми.');
    }
    const prefix = from ? from+'/' : '';
    if (piece.items.some((_,i)=>to.startsWith(prefix+'children/'+(piece.start+i)+'/'))) {
      throw Error('Нельзя перенести слагаемое внутрь самого себя.');
    }
    if (source.terms.length<2) throw Error('Нельзя оставить аргумент пустым.');
    if (from===to && (at===term || at===term+1)) throw Error('Слагаемое уже здесь.');
    const remove = node=>sum(split(node).filter((_,i)=>i!==term));
    const insert = node=>{
      const terms = split(node);
      terms.splice(at,0,piece);
      return sum(terms);
    };
    // Rewrite the deeper argument first, before its parent changes indices.
    if (from===to && at>term) at--;
    result = to.length>from.length ? rewrite(rewrite(tree,to,insert),from,remove)
      : rewrite(rewrite(tree,from,remove),to,insert);
  }
  checkTree(result, message=>{throw Error(message);});
  return result;
}
