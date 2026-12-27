import {functions, signs, spaces} from '../core/notation.js';
import {limits} from '../core/tree.js';

// Keep UTF-16 offsets even inside comments. Consume escaped control symbols in pairs.
const visible = text => text.replace(/\\.|%[^\r\n]*/gs, s => s[0] === '%' ? ' '.repeat(s.length) : s);
export const isEquation = text => /\\(?:begin|end)\s*\{\s*(?:equation|align|gather|cases)\b/.test(visible(text));
const token = /\\(?:(begin|end)\s*\{(equation|align|gather|cases)(\*?)\}|(label|eqref|ref|tag\*?)\s*\{([\p{L}\p{N}:._+-]+)\}|(\\)\*?(?:\[\s*-?\d+(?:\.\d+)?(?:pt|em|ex|mm|cm)\s*\])?|(text\s*\{)|([a-zA-Z]+|.))|[\\{}$#&^_]/gsu;
const safe = new Set(['frac','sqrt','left','right','%','&','{','}','_','!',';',',',...functions,...signs.keys(),...spaces.keys()]);

export function scan(original) {
  const code = visible(original);
  const header = code.match(/^\s*(?:\\documentclass\{article\}\s*)?(?:\\usepackage\{amsmath\}\s*)?(?:\\usepackage\{hyperref\}\s*)?\\begin\{document\}/)?.[0];
  const footer = header && /\\end\{document\}\s*$/.exec(code);
  const stop = footer?.index ?? code.length;
  const body = code.slice(0,stop).split('');
  const environments = [], labels = new Set(), refs = [], groups = [];
  let env, row, parent, literal, count = 0;
  function mask(start,end,value=' ') {
    body.fill(' ',start,end);
    body[start] = value;
  }
  function nextRow(start) {
    row = {start,alignments:[]};
    env.rows.push(row);
  }
  const fail = (start,end,message='Фрагмент не поддерживается.') => ({issue:{start,end,message},environments:[]});
  const escape = original.indexOf('^^');
  if (escape >= 0) return fail(escape,escape+2);
  if (header && !footer) return fail(code.length,code.length,'Нет конца документа.');
  const lexer = new RegExp(token);
  lexer.lastIndex = header?.length ?? 0;
  for (const m of code.slice(0,stop).matchAll(lexer)) {
    const [part,boundary,name,star,meta,key,breakLine,text,command] = m;
    const start = m.index, end = start + part.length;
    const bad = message => fail(start,end,message);
    if (meta === 'ref' || meta === 'eqref') {
      refs.push({key,start,end});
      mask(start,end,'x');
    } else if (boundary) {
      if (groups.length) return bad();
      if (boundary === 'begin') {
        if (env) {
          if (name !== 'cases' || env.name === 'cases') return bad();
          parent = {env,row};
        }
        if (environments.length >= limits.cells) return bad('Слишком много окружений.');
        env = {name,starred:!!star,start,rows:[]};
        environments.push(env);
        nextRow(end);
      } else {
        if (env?.name !== name || env.starred !== !!star) return bad('Границы окружения не совпадают.');
        row.end = start;
        env.end = end;
        if (parent) {
          env.content = body.slice(env.start,end).join('');
          mask(env.start,end,'x');
        }
        env = parent?.env;
        row = parent?.row;
        parent = null;
      }
    } else if (!env || part === '$' || part === '#') return bad();
    else if (part === '{' || text) {
      if (groups.length >= limits.depth) return bad('Слишком много вложенных групп.');
      groups.push(start);
      if (text && !literal) literal = {start,depth:groups.length};
    } else if (part === '}') {
      if (!groups.length) return bad('Лишняя закрывающая скобка.');
      if (literal?.depth === groups.length) {
        mask(literal.start,end,'x');
        literal = null;
      }
      groups.pop();
    } else if (meta || command === 'notag' || command === 'nonumber') {
      const field = meta === 'label' ? 'label' : meta ? 'tag' : 'suppressed';
      if (groups.length || row[field] || field === 'label' && labels.has(key)) return bad('Неоднозначная метка или нумерация.');
      if (field === 'label') labels.add(key);
      row[field] = key ?? true;
      mask(start,end);
    } else if (breakLine || part === '&') {
      if (groups.length) mask(start,end);
      else {
        if (++count > limits.cells || env.name === 'equation') return bad();
        if (breakLine) {
          if (code[end] === '[') return bad();
          row.end = start;
          nextRow(end);
        } else {
          if (env.name === 'gather' || env.name === 'cases' && row.alignments.length) return bad();
          row.alignments.push(start);
          mask(start,end);
        }
      }
    } else if (part === '\\' || command && !safe.has(command)) return bad();
  }
  if (groups.length) return fail(groups.at(-1),groups.at(-1)+1,'Группа не закрыта.');
  for (const ref of refs) if (!labels.has(ref.key)) return fail(ref.start,ref.end,'Метка для ссылки не найдена.');
  if (env) {
    const missing = '\\end{' + env.name + (env.starred ? '*' : '') + '}';
    return {...fail(stop,stop,'Не хватает ' + missing + '.'),missing};
  }
  return {environments,body:body.join('')};
}
