// Этот формат доступен только на чтение. Никакие строки из него не
// передаются в интерпретатор команд, разметку или сообщения пользователю.
export const DOCS_MIME = 'application/x-vnd.google-docs-document-slice-clip+wrapped';

const MAX_JSON = 512 * 1024;
const MAX_SPACERS = 4096;
const MAX_COMMANDS = 512;
const MAX_DEPTH = 20;
const OPEN = '\x1a', CLOSE = '\x1e', START = '\x19', END = '\x1b', SEP = '\x1d', LEAF = '\x1f';

export class ClipboardError extends Error {}

function requireValid(value) {
  if (!value) throw new ClipboardError('Структура формулы из Google Документов повреждена или не поддерживается. Откройте копию DOCX.');
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// JSON.parse выбирает последнее из одноимённых полей. Отклоняем неоднозначные
// объекты до разбора и ограничиваем вложенность, в том числе в пропускаемых полях.
function parseObject(raw) {
  requireValid(typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_JSON);
  const stack = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '[' || ch === '{') {
      requireValid(stack.length < 64);
      stack.push(ch === '{' ? new Set() : null);
    } else if (ch === ']' || ch === '}') {
      requireValid(stack.length && (stack.pop() === null) === (ch === ']'));
    } else if (ch === '"') {
      const start = i;
      while (++i < raw.length && raw[i] !== '"') {
        if (raw[i] === '\\') i++;
      }
      requireValid(i < raw.length);
      const keys = stack.at(-1);
      if (!keys) continue;
      let next = i + 1;
      while (next < raw.length && /[\t\n\r ]/.test(raw[next])) next++;
      if (raw[next] === ':') {
        const key = JSON.parse(raw.slice(start, i + 1));
        requireValid(!keys.has(key));
        keys.add(key);
      }
    }
  }
  requireValid(!stack.length);
  const value = JSON.parse(raw);
  requireValid(record(value));
  return value;
}

function readSlice(payload) {
  try {
    const wrapper = parseObject(payload);
    requireValid(Object.hasOwn(wrapper, 'data'));
    const data = parseObject(wrapper.data);
    requireValid(Object.hasOwn(data, 'resolved') && record(data.resolved));
    return data.resolved;
  } catch {
    // В сообщении самого JSON.parse может оказаться фрагмент документа.
    throw new ClipboardError('Не удалось прочитать данные Google Документов. Скопируйте одну формулу или откройте копию DOCX.');
  }
}

function commandsFor(spacers, styles) {
  requireValid(Array.isArray(styles) && styles.length <= spacers.length);
  const commands = new Map();
  for (let i = 0; i < styles.length; i++) {
    const style = styles[i];
    if (style === null) continue;
    requireValid(commands.size < MAX_COMMANDS && (spacers[i] === START || spacers[i] === LEAF));
    requireValid(record(style) && Object.hasOwn(style, 'eqfs_c') && typeof style.eqfs_c === 'string');
    requireValid(style.eqfs_c.length <= 32);
    commands.set(i, style.eqfs_c);
  }
  return commands;
}

const symbol = (value, kind = 'identifier') => ({ type: 'symbol', kind, value });
const empty = () => ({ type: 'row', children: [] });
const script = (base, sub, sup) => ({ type: 'script', base, sub, sup, position: 'side' });
const letters = new Map([['\\alpha', 'α'], ['\\beta', 'β'], ['\\gamma', 'γ'], ['\\theta', 'θ']]);

function leaf(command) {
  if (letters.has(command)) return symbol(letters.get(command));
  if (command === '\\leq') return symbol('≤', 'operator');
  if (command === '\\sin' || command === '\\log') {
    return { type: 'function', name: symbol(command === '\\sin' ? 'sin' : 'log'), body: empty() };
  }
  throw new ClipboardError('В формуле есть незнакомый знак Google Документов. Откройте копию DOCX.');
}

const arity = new Map([
  ['\\frac', 2], ['\\sqrt', 1], ['\\rootof', 2], ['\\subscript', 2],
  ['\\superscript', 2], ['\\subsuperscript', 3], ['\\sumab', 2], ['\\intab', 2],
]);

function operation(command, [a, b, c]) {
  switch (command) {
    case '\\frac': return { type: 'fraction', numerator: a, denominator: b, bar: 'bar' };
    case '\\sqrt': return { type: 'root', body: a, degree: null };
    case '\\rootof': return { type: 'root', body: b, degree: a };
    case '\\subscript':
    case '\\superscript':
    case '\\subsuperscript': {
      const sub = command === '\\superscript' ? null : b;
      const sup = command === '\\subscript' ? null : (c ?? b);
      if (a.type === 'function' && a.name.type === 'symbol') return { ...a, name: script(a.name, sub, sup) };
      return script(a, sub, sup);
    }
    // Следующее слагаемое в полученных данных находится вне знака суммы
    // или интеграла. Не угадываем границу его аргумента.
    case '\\sumab': return { type: 'nary', operator: '∑', sub: a, sup: b, body: empty(), position: 'limits' };
    case '\\intab': return { type: 'nary', operator: '∫', sub: a, sup: b, body: empty(), position: 'side' };
    default: throw new ClipboardError('Неизвестная конструкция Google Документов. Откройте копию DOCX.');
  }
}

// Индексом служит номер кодовой единицы UTF-16. Конец массива стилей может
// не содержать завершающие null. У каждого узла и листа должна быть команда.
export function decodeEquation(spacers, styles) {
  requireValid(typeof spacers === 'string' && spacers.length <= MAX_SPACERS);
  return decodeCommands(spacers, commandsFor(spacers, styles));
}

// Надстройка передаёт только пары «позиция — команда» прошедшей отбор формулы.
export function decodeCommands(spacers, commands) {
  requireValid(typeof spacers === 'string' && spacers.length <= MAX_SPACERS);
  requireValid(spacers.startsWith(OPEN) && spacers.endsWith(CLOSE));
  requireValid(commands instanceof Map && commands.size <= MAX_COMMANDS);
  for (const [index, command] of commands) {
    requireValid(Number.isInteger(index) && (spacers[index] === START || spacers[index] === LEAF));
    requireValid(typeof command === 'string' && command.length <= 32);
  }
  let i = 1;

  function sequence(stop, depth) {
    requireValid(depth <= MAX_DEPTH);
    const children = [];
    let parentheses = 0;
    while (i < spacers.length && spacers[i] !== stop) {
      const marker = spacers[i];
      if (marker === START) {
        const command = commands.get(i++);
        const count = arity.get(command);
        if (!count) throw new ClipboardError('Неизвестная конструкция Google Документов. Откройте копию DOCX.');
        const args = [];
        for (let j = 0; j < count; j++) {
          args.push(sequence(j === count - 1 ? END : SEP, depth + 1));
        }
        children.push(operation(command, args));
      } else if (marker === LEAF) {
        children.push(leaf(commands.get(i++)));
      } else if (/[0-9]/.test(marker)) {
        const start = i++;
        while (i < spacers.length && /[0-9]/.test(spacers[i])) i++;
        children.push(symbol(spacers.slice(start, i), 'number'));
      } else {
        const ch = String.fromCodePoint(spacers.codePointAt(i));
        i += ch.length;
        if (/^\p{L}$/u.test(ch)) {
          children.push(symbol(ch));
        } else {
          requireValid('+-−=()'.includes(ch));
          if (ch === '(') parentheses++;
          if (ch === ')') requireValid(--parentheses >= 0);
          children.push(symbol(ch === '-' ? '−' : ch, 'operator'));
        }
      }
    }
    requireValid(children.length > 0 && parentheses === 0 && spacers[i] === stop);
    i++;
    return children.length === 1 ? children[0] : { type: 'row', children };
  }

  const tree = sequence(CLOSE, 0);
  requireValid(i === spacers.length);
  return tree;
}

export function readDocsTree(payload) {
  const part = readSlice(payload);
  requireValid(Object.hasOwn(part, 'dsl_spacers') && typeof part.dsl_spacers === 'string');
  const spacers = part.dsl_spacers;
  // Обычное выделение текста в Документах тоже может иметь этот MIME.
  if (!/[\x19-\x1b\x1d-\x1f]/.test(spacers)) return null;
  if (!spacers.startsWith(OPEN) || !spacers.endsWith(CLOSE)) {
    throw new ClipboardError('Выделите только одну формулу Google Документов, без пробелов и соседнего текста.');
  }
  requireValid(Object.hasOwn(part, 'dsl_styleslices') && Array.isArray(part.dsl_styleslices));
  requireValid(part.dsl_styleslices.length <= 128);
  let styles;
  for (const slice of part.dsl_styleslices) {
    requireValid(record(slice) && Object.hasOwn(slice, 'stsl_type') && typeof slice.stsl_type === 'string');
    if (slice.stsl_type !== 'equation_function') continue;
    requireValid(styles === undefined && Object.hasOwn(slice, 'stsl_styles') && Array.isArray(slice.stsl_styles));
    styles = slice.stsl_styles;
  }
  requireValid(styles !== undefined);
  return decodeEquation(spacers, styles);
}
