import {unsafeTex} from '../core/model.js';
import {checkString} from '../core/tree.js';
import {functions, marks, signs, styles, spaces} from '../core/notation.js';
import {isFileCommand, previewFile} from './model.js';

const builtin = new Set(['frac','sqrt','left','right',...functions,...marks.keys(),
  ...signs.keys(),...styles.keys(),...spaces.keys()]);
const tooLarge = 'Превышен предел размера или сложности раскрытия макросов.';

// HTML normalizes CRLF and CR to LF. Preserve the BOM and the exact breaks
// outside an edit, even in a file with mixed line endings.
export function editProject(original, value, range) {
  checkString(value);
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : '';
  const source = original.slice(bom.length);
  const old = source.replace(/\r\n?/g,'\n');
  const breaks = source.match(/\r\n?|\n/g) ?? [];
  // A text diff alone cannot tell which of two identical lines was removed.
  // For a known browser selection splice against its original byte spelling.
  if (range && range.start >= 0 && range.end >= range.start && range.end <= old.length &&
      !(range.start === 0 && range.end === old.length)) {
    const {start,end} = range;
    const tail = value.length - (old.length-end);
    if (tail >= start && value.startsWith(old.slice(0,start)) && value.endsWith(old.slice(end))) {
      const offset = n => {
        const lines = old.slice(0,n).match(/\n/g)?.length ?? 0;
        return n + breaks.slice(0,lines).filter(line=>line === '\r\n').length;
      };
      const left = offset(start), right = offset(end);
      const insert = value.slice(start,tail);
      const replacement = left === right ? insert.replace(/\n/g,breaks[0] ?? '\n') :
        editProject(source.slice(left,right),insert);
      return bom + source.slice(0,left) + replacement + source.slice(right);
    }
  }
  const delta = value.length - old.length;
  let left = 0, right = value.length;
  while (left < right && old[left] === value[left]) left++;
  while (right > left && right-delta > left && value[right-1] === old[right-1-delta]) right--;
  const shift = breaks.length - (value.match(/\n/g)?.length ?? 0);
  // Match complete, unambiguous unchanged lines between two edits in a
  // single paste. The UI also updates the reference on each input event.
  const offsets = new Map(), repeated = new Set();
  const lines = shift ? value.split('\n') : [];
  if (shift) {
    for (const [i,line] of old.split('\n').entries()) {
      if (offsets.has(line)) repeated.add(line);
      else offsets.set(line,i);
    }
    const seen = new Set();
    for (const line of lines) {
      if (seen.has(line)) repeated.add(line);
      seen.add(line);
    }
  }
  let index = 0;
  return bom + value.replace(/\n/g, (_,at) => {
    const i = index++;
    if (at >= right) return breaks[i+shift];
    if (at < left || !shift) return breaks[i];
    const line = lines[i];
    const previous = repeated.has(line) ? undefined : offsets.get(line);
    return breaks[previous] ?? breaks[0] ?? '\n';
  });
}

function close(source, start) {
  if (source[start] !== '{') throw Error('Нужен аргумент в фигурных скобках.');
  let level = 1;
  for (let i = start+1; i < source.length; i++) {
    if (source[i] === '{' && ++level > 32) throw Error(tooLarge);
    if (source[i] === '}' && --level === 0) return i;
  }
  throw Error('Не закрыта фигурная скобка.');
}

function unknown(name, definitions) {
  const near = name.length >= 3 && [...definitions.keys(),...builtin].find(other => {
    if (Math.abs(other.length-name.length) > 1) return false;
    let i = 0;
    while (i < name.length && name[i] === other[i]) i++;
    return name.slice(i+1) === other.slice(i+1) || name.slice(i) === other.slice(i+1) ||
      name.slice(i+1) === other.slice(i);
  });
  return near ? 'Возможная опечатка в \\' + name + '. Проверьте \\' + near + '.' :
    'Неизвестный макрос \\' + name + '. Добавьте его определение в начало этого проекта.';
}

export function previewProject(text) {
  checkString(text);
  if (text.length > 16384) throw Error('Предел размера проекта — 16 384 знака UTF-16.');
  const code = text.replace(/\\.|%[^\r\n]*/gs, part => part[0] === '%' ? ' ' : part).trim();
  if (text.includes('^^') || /\\(?![A-Za-z])|[&$<>~]/.test(code)) throw Error('Недопустимый знак или команда проекта.');
  const definitions = new Map();
  const header = /\\newcommand\s*\{\s*\\([A-Za-z]{1,32})\s*\}\s*(\[1\])?\s*/y;
  let cursor = 0;
  while (code.startsWith('\\newcommand',cursor)) {
    header.lastIndex = cursor;
    const match = header.exec(code);
    if (!match) throw Error('Проверьте \\newcommand. Допустим один аргумент [1] или ни одного.');
    if (definitions.size >= 32) throw Error('Предел проекта — 32 определения.');
    const [,name,argument] = match;
    if (unsafeTex('\\'+name) || isFileCommand(name) || definitions.has(name)) {
      throw Error('Имя \\' + name + ' запрещено или уже занято.');
    }
    const end = close(code,header.lastIndex);
    const body = code.slice(header.lastIndex+1,end).trim();
    if (!body || !!argument !== body.includes('#1')) throw Error('Проверьте тело и параметр #1 для \\' + name + '.');
    definitions.set(name,{body,argument});
    cursor = end+1;
    while (cursor < code.length && /\s/.test(code[cursor])) cursor++;
  }
  let formula = code.slice(cursor);
  const wrapper = /^\\begin\{(equation\*?)\}([\s\S]*)\\end\{\1\}$/.exec(formula);
  if (wrapper) formula = wrapper[2];
  if (!formula.trim()) throw Error('Введите формулу после определений.');

  // Compile each template once, including unused definitions. Bound both
  // intermediate work and output before copying a repeated argument.
  let budget = 65536;
  function compile(def, depth) {
    if (def.active) throw Error('Рекурсия в определениях макросов.');
    if (!def.template) {
      def.active = true;
      def.template = expand(def.body,!!def.argument,depth+1).split('#1');
      def.active = false;
    }
    return def.template;
  }
  function expand(source, parameter, depth) {
    if (depth > 32 || (budget -= source.length) < 0) throw Error(tooLarge);
    if (unsafeTex(source)) throw Error('Ссылки, внешние действия и исполняемые команды запрещены.');
    if ((parameter ? /#(?!1)/ : /#/).test(source)) throw Error('Недопустимый параметр макроса.');
    const words = /\\([A-Za-z]+)/g;
    let out = '', start = 0, match, command = false;
    function emit(piece) {
      if (!piece) return;
      if ((budget -= piece.length) < 0 || out.length + piece.length > 8192) throw Error(tooLarge);
      // A token boundary must survive substitution, e.g. \to\R with \R = y.
      if (command && /^[A-Za-z]/.test(piece)) out += ' ';
      out += piece;
      command = /\\[A-Za-z]+$/.test(piece);
    }
    while ((match = words.exec(source))) {
      const name = match[1];
      if (builtin.has(name)) continue;
      const def = definitions.get(name);
      if (!def) {
        if (isFileCommand(name)) throw Error('Команда \\' + name + ' недоступна в проектах.');
        throw Error(unknown(name,definitions));
      }
      emit(source.slice(start,match.index));
      const template = compile(def,depth);
      let value = '';
      if (def.argument) {
        let i = words.lastIndex;
        while (i < source.length && /\s/.test(source[i])) i++;
        const end = close(source,i);
        value = expand(source.slice(i+1,end),parameter,depth+1);
        if (!value.trim()) throw Error('Пустой аргумент макроса.');
        words.lastIndex = end+1;
      }
      start = words.lastIndex;
      emit(template[0]);
      for (let i = 1; i < template.length; i++) {
        emit(value);
        emit(template[i]);
      }
    }
    emit(source.slice(start));
    if (out.length > 8192) throw Error(tooLarge);
    return out;
  }
  for (const def of definitions.values()) compile(def,0);
  const expanded = expand(formula,false,0);
  const {tree,warnings} = previewFile({text:expanded,extension:'.tex'});
  return {tree,text,expanded,warnings};
}
