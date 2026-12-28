import {parseLatexSource} from '../core/source.js';
import {blank, limits} from '../core/tree.js';
import {readLocalFile} from './model.js';
import {scan} from './environments.js';

function key(value) {
  if (typeof value !== 'string' || value.length > 128 ||
      !/^(?:[a-zA-Z0-9+*/=.^_(){} \t\r\n-]|\\(?:sqrt|frac)(?![a-zA-Z]))+$/.test(value) || value.includes('^^')) return;
  const {tree,warnings} = parseLatexSource(value);
  if (tree && !blank(tree) && !warnings.length) return JSON.stringify(tree);
}

// Mask literals before the environment lexer sees fake TeX. Keep UTF-16 offsets.
function mask(source, skip) {
  const tokens = /%[^\r\n]*|\\(?:begin\s*\{(verbatim\*?|Verbatim|lstlisting|minted|comment)\}|(verb\*?|lstinline)(?![a-zA-Z])|(texttt|section|chapter)\*?\s*\{|[a-zA-Z]+|.)/gsu;
  const chars = source.split('');
  let m;
  while ((m = tokens.exec(source))) {
    const [part,block,inline,group] = m;
    const start = m.index;
    const bad = () => { throw Error('Не удалось определить границы примера или заголовка.'); };
    if (block) {
      const close = '\\end{' + block + '}';
      const pos = source.indexOf(close,tokens.lastIndex);
      if (pos < 0) bad();
      tokens.lastIndex = pos + close.length;
    } else if (inline) {
      const delimiter = source[tokens.lastIndex];
      if (!delimiter || /[\s\\a-zA-Z0-9*\[\]{}]/.test(delimiter)) bad();
      const pos = source.indexOf(delimiter,tokens.lastIndex+1);
      if (pos < 0 || /[\n\r]/.test(source.slice(start,pos))) bad();
      tokens.lastIndex = pos+1;
    } else if (group) {
      const braces = /\\.|[{}%]/gsu;
      braces.lastIndex = tokens.lastIndex;
      let depth = 1;
      while (depth) {
        const next = braces.exec(source)?.[0];
        if (!next || next === '%' || depth > limits.depth) bad();
        if (next === '{') depth++;
        if (next === '}') depth--;
      }
      tokens.lastIndex = braces.lastIndex;
    } else if (part[0] !== '%') continue;
    chars.fill(' ',start,tokens.lastIndex);
    if (!group || group === 'texttt') skip(start,part[0] === '%' ? 'Комментарий.' : 'Пример кода.');
  }
  return chars.join('');
}

// A node span may omit redundant braces. Locate the second group from
// the complete fraction and verify its contents against the actual tree.
function denominator(snapshot,node,wanted,add,original) {
  const span = snapshot.rangeOf(node,'utf16');
  if (!span) return;
  const part = snapshot.source.slice(span.start,span.end);
  if (!/^\\frac\s*\{/.test(part) || !part.endsWith('}') || /\\[{}]/.test(part)) return;
  let left = part.length-1, depth = 1;
  while (left && depth) {
    const c = part[--left];
    if (c === '}') depth++;
    if (c === '{') depth--;
  }
  if (depth || !part.slice(0,left).trimEnd().endsWith('}')) return;
  const raw = part.slice(left+1,-1);
  // A masked command at either edge can look like ignorable white
  // space. The complete original denominator must match its parsed span.
  if (original.slice(span.start+left+1,span.end-1) !== raw) return;
  const value = raw.trim();
  if (key(value) !== wanted || JSON.stringify(node.denominator) !== wanted) return;
  add(span.start + left + 1 + raw.length - raw.trimStart().length,value);
}

function inspect(source,name,query,wanted,skipped,capacity) {
  const lines = new Uint32Array(source.length+1);
  let line = 1;
  for (let i=0; i<source.length; i++) {
    lines[i] = line;
    if (source[i] === '\n' || source[i] === '\r' && source[i+1] !== '\n') line++;
  }
  lines[source.length] = line;
  const hits = [];
  let omitted = 0;
  const skip = (start,message) => {
    if (omitted++ < 25) skipped.push({name,line:lines[start],message});
  };
  if (source.includes('^^')) throw Error('Управляющие последовательности ^^ не поддерживаются.');
  const {body,environments,issue} = scan(mask(source,skip));
  if (omitted > 25) skipped.push({name,line:1,message:'Другие пропуски — ' + (omitted-25) + '.'});
  if (issue || !environments.length) {
    skipped.push({name,line:lines[issue?.start ?? 0],message:issue?.message ?? 'Нет поддерживаемых окружений.'});
    return [];
  }
  for (const env of environments) for (const {start,end} of env.rows) {
    const environment = env.name + (env.starred ? '*' : '');
    const row = env.content ? env.content.slice(start-env.start,end-env.start) : body.slice(start,end);
    const snapshot = parseLatexSource(row);
    if (!snapshot.tree || blank(snapshot.tree) || snapshot.warnings.length) {
      skipped.push({name,line:lines[start],message:'Файл пропущен. Не удалось проверить строку формулы.'});
      return [];
    }
    function add(offset,value) {
      const pos = start+offset;
      if (source.slice(pos,pos+value.length) !== value) return;
      if (hits.length >= capacity) throw Error('Слишком много совпадений. Уточните запрос или выберите меньше файлов.');
      hits.push(Object.freeze({source,name,environment,line:lines[pos],start:pos,end:pos+value.length,value}));
    }
    function visit(node) {
      if (node.type === 'fraction') denominator(snapshot,node,wanted,add,source.slice(start,end));
      for (const child of Object.values(node)) if (child && typeof child === 'object') visit(child);
    }
    if (wanted) visit(snapshot.tree);
    else for (let i=row.indexOf(query); i>=0; i=row.indexOf(query,i+query.length)) add(i,query);
  }
  return hits.sort((a,b) => a.start-b.start);
}

export async function searchProject(files,query,mode='denominator') {
  const selected = Array.from(files);
  if (!selected.length || selected.length > 16 || selected.some(f => !/\.tex$/i.test(f.name))) {
    throw Error('Выберите от 1 до 16 файлов .tex.');
  }
  if (new Set(selected.map(f => f.name.toLowerCase())).size !== selected.length) throw Error('Выберите файлы с разными именами.');
  if (typeof query !== 'string' || !query.trim() || query.length > 128) throw Error('Введите запрос длиной до 128 знаков.');
  const wanted = mode === 'denominator' && key(query);
  if (!wanted && mode !== 'text') throw Error('Введите простой знаменатель, например x+1.');
  const skipped = [], hits = [], owners = new Map();
  for (const file of selected) {
    const {name} = file;
    try {
      const {bytes} = await readLocalFile(file,true);
      const source = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
      const found = inspect(source,name,query,wanted,skipped,250-hits.length);
      for (const hit of found) owners.set(hit,{file,bytes});
      hits.push(...found);
    } catch (error) {
      skipped.push({name,line:1,message:error?.constructor === Error ? error.message : 'Файл недоступен.'});
    }
  }
  return {hits,skipped,async copy(hit,value,fresh) {
    const owner = owners.get(hit);
    if (!wanted || !owner) throw Error('Выберите найденный знаменатель.');
    const next = key(value);
    if (!next || value !== value.trim() || value === hit.value) throw Error('Введите новый знаменатель без пробелов по краям.');
    const {source,name,start,end} = hit;
    const text = source.slice(0,start)+value+source.slice(end);
    if (text.length > limits.source+Number(text.startsWith('\uFEFF')) ||
        !inspect(text,name,value,next,[],limits.cells).some(t => t.start === start && t.value === value)) {
      throw Error('Не удалось проверить замену в копии.');
    }
    if (!fresh || fresh === owner.file || fresh.name !== name) throw Error('Повторно выберите исходный файл ' + name + '.');
    const {bytes} = await readLocalFile(fresh,true);
    if (owner.bytes.length !== bytes.length || !bytes.every((byte,i) => byte === owner.bytes[i])) {
      throw Error('Исходный файл изменился. Выберите файлы и повторите поиск.');
    }
    return {text,format:'latex',copy:true,originalName:name,reservedNames:selected.map(file=>file.name)};
  }};
}
