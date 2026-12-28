import { checkTree, row as emptyRow } from '../core/tree.js';

const reject = message => { throw Error(message); };
const fields = {fraction:['numerator','denominator'], root:['degree','body'],
  script:['base','sub','sup'], function:['name','body'], nary:['sub','sup','body'],
  fence:['body'], style:['body'], accent:['body'], enclosure:['body']};

// Count occurrences, not object identities. Two positions can share a subtree.
function locate(tree) {
  checkTree(tree,reject);
  const items = [];
  function visit(node,path) {
    if (node.type === 'matrix') {
      if (node.layout === 'matrix') items.push({node,path});
      node.rows.forEach((line,i)=>line.forEach((cell,j)=>visit(cell,[...path,'rows',i,j])));
    } else if (node.type === 'row') {
      node.children.forEach((item,i)=>visit(item,[...path,'children',i]));
    } else {
      for (const key of fields[node.type] ?? []) {
        if (node[key]) visit(node[key],[...path,key]);
      }
    }
  }
  visit(tree,[]);
  return items;
}

export function matrixList(tree) {
  return locate(tree).map(item=>item.node);
}

export function editMatrix(tree,{index=0,row,column,axis,action}) {
  const item = Number.isInteger(index) && locate(tree)[index];
  if (!item || !['row','column'].includes(axis)) reject('Выберите матрицу и направление.');
  const {node,path} = item;
  const rows = node.rows.map(line=>line.slice());
  const height = rows.length, width = rows[0].length;
  if (rows.some(line=>line.length!==width)) reject('Выровняйте строки матрицы в быстром вводе.');
  if (!Number.isInteger(row) || row<0 || row>=height ||
      !Number.isInteger(column) || column<0 || column>=width) reject('Выберите ячейку матрицы.');
  const vertical = axis==='row';
  const at = vertical ? row : column, size = vertical ? height : width;
  let next = at;
  function change(line) {
    switch (action) {
      case 'before': case 'after':
        next = at + Number(action==='after');
        line.splice(next,0,vertical ? Array.from({length:width},()=>emptyRow([])) : emptyRow([]));
        break;
      case 'remove':
        if (size===1) reject('Оставьте хотя бы одну строку и один столбец.');
        line.splice(at,1);
        next = Math.min(at,size-2);
        break;
      case 'previous': case 'next':
        next = at + (action==='previous' ? -1 : 1);
        if (next<0 || next>=size) reject('Достигнута граница матрицы.');
        [line[at],line[next]] = [line[next],line[at]];
        break;
      default: reject('Выберите действие с матрицей.');
    }
  }
  if (vertical) change(rows);
  else rows.forEach(change);
  function replace(value,i) {
    if (i===path.length) return {...node,rows};
    const copy = Array.isArray(value) ? value.slice() : {...value};
    copy[path[i]] = replace(value[path[i]],i+1);
    return copy;
  }
  const result = replace(tree,0);
  checkTree(result,reject);
  return {tree:result,row:vertical?next:row,column:vertical?column:next};
}
