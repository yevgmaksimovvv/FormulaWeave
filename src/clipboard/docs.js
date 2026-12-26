import { docsFences, docsFunctions, docsMarks, docsOperators, docsSigns } from './vocabulary.js';

// Этот формат доступен только на чтение. Никакие строки из него не
// передаются в интерпретатор команд, разметку или сообщения пользователю.
export const DOCS_MIME = 'application/x-vnd.google-docs-document-slice-clip+wrapped';

const MAX_JSON = 512 * 1024;
const MAX_SPACERS = 4096;
const MAX_COMMANDS = 512;
const MAX_DEPTH = 20;
const OPEN = '\x1a', CLOSE = '\x1e', START = '\x19', END = '\x1b', SEP = '\x1d', LEAF = '\x1f';

export class ClipboardError extends Error {}

export function plainDocsText(value) {
  const parts = value.split('/');
  return parts.length <= 2 && parts.every(part => part.trim() && /^[\p{L}0-9 ]+$/u.test(part));
}

function requireValid(value) {
  if (!value) throw new ClipboardError('Структура формулы из Google Документов повреждена или не поддерживается. Вставьте исходник LaTeX.');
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
    throw new ClipboardError('Не удалось прочитать данные Google Документов. Скопируйте одну формулу или вставьте исходник LaTeX.');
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
const fence = (pair, body) => ({ type: 'fence', left: pair[0], right: pair[1], body });
const fn = name => ({ type: 'function', name, body: empty() });
const parts = node => node.type === 'row' ? node.children : [node];

function leaf(command) {
  const sign = docsSigns.get(command);
  if (sign) return symbol(sign, /^\p{L}$/u.test(sign) ? 'identifier' : 'operator');
  if (docsFunctions.has(command)) return fn(symbol(command.slice(1)));
  throw new ClipboardError('В формуле есть незнакомый знак Google Документов. Вставьте исходник LaTeX.');
}

const arity = new Map([
  ['\\frac', 2], ['\\sqrt', 1], ['\\rootof', 2], ['\\subscript', 2],
  ['\\superscript', 2], ['\\subsuperscript', 3], ['\\limab', 2], ['\\mina', 1], ['\\maxa', 1],
  ['\\binomab', 2], ['\\boldsymbol', 1], ['\\text', 1],
  ...[...docsOperators.keys()].map(command => [command, 2]),
  ...[...docsFences.keys(), ...docsMarks.keys()].map(command => [command, 1]),
]);

function operation(command, [a, b, c], warn) {
  if (docsFences.has(command)) return fence(docsFences.get(command), a);
  if (docsMarks.has(command)) {
    return { type: 'accent', mark: docsMarks.get(command), position: command === '\\underline' ? 'under' : 'over', body: a };
  }
  // Границы тела оператора в данных отсутствуют. Оставляем соседние
  // выражения за знаком, а отсутствующие пределы явно помечаем null.
  if (docsOperators.has(command)) {
    const operator = docsOperators.get(command);
    const position = operator === '∫' || operator === '∮' ? 'side' : 'limits';
    return { type: 'nary', operator, position, sub: a, sup: b, body: empty() };
  }
  switch (command) {
    case '\\frac': return { type: 'fraction', numerator: a, denominator: b, bar: 'bar' };
    case '\\binomab':
      warn?.('По команде Google Документов восстановлен биномиальный коэффициент. Проверьте скобки и отсутствие дробной черты.');
      return fence('()', { type: 'fraction', numerator: a, denominator: b, bar: 'noBar' });
    case '\\boldsymbol':
      warn?.('Восстановлено жирное начертание из Google Документов. Сверьте его с оригиналом.');
      return { type: 'style', body: a, variant: 'bold-italic', color: null };
    case '\\limab': {
      const sub = { type: 'row', children: [...parts(a), symbol('→', 'operator'), ...parts(b)] };
      return fn({ type: 'script', base: symbol('lim'), sub, sup: null, position: 'limits' });
    }
    case '\\mina':
    case '\\maxa': {
      const base = symbol(command === '\\mina' ? 'min' : 'max');
      return fn(a ? { type: 'script', base, sub: a, sup: null, position: 'limits' } : base);
    }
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
    default: throw new ClipboardError('Неизвестная конструкция Google Документов. Вставьте исходник LaTeX.');
  }
}

// Индексом служит номер кодовой единицы UTF-16. Конец массива стилей может
// не содержать завершающие null. У каждого узла и листа должна быть команда.
export function decodeEquation(spacers, styles, warn) {
  requireValid(typeof spacers === 'string' && spacers.length <= MAX_SPACERS);
  return decodeCommands(spacers, commandsFor(spacers, styles), warn);
}

// Надстройка передаёт только пары «позиция — команда» прошедшей отбор формулы.
export function decodeCommands(spacers, commands, warn) {
  requireValid(typeof spacers === 'string' && spacers.length <= MAX_SPACERS);
  requireValid(spacers.startsWith(OPEN) && spacers.endsWith(CLOSE));
  requireValid(commands instanceof Map && commands.size <= MAX_COMMANDS);
  for (const [index, command] of commands) {
    requireValid(Number.isInteger(index) && (spacers[index] === START || spacers[index] === LEAF));
    requireValid(typeof command === 'string' && command.length <= 32);
  }
  let i = 1;

  function sequence(stop, depth, optional = false) {
    requireValid(depth <= MAX_DEPTH);
    if (optional && spacers[i] === stop) { i++; return null; }
    const children = [];
    const brackets = [];
    while (i < spacers.length && spacers[i] !== stop) {
      const marker = spacers[i];
      if (marker === START) {
        const command = commands.get(i++);
        const count = arity.get(command);
        if (!count) throw new ClipboardError('Неизвестная конструкция Google Документов. Вставьте исходник LaTeX.');
        if (command === '\\text') {
          const end = spacers.indexOf(END, i);
          requireValid(end > i && depth < MAX_DEPTH);
          const value = spacers.slice(i, end);
          requireValid(plainDocsText(value));
          children.push({ type: 'text', value });
          i = end + 1;
          continue;
        }
        const args = [];
        const bounds = docsOperators.has(command) || command === '\\mina' || command === '\\maxa';
        for (let j = 0; j < count; j++) {
          args.push(sequence(j === count - 1 ? END : SEP, depth + 1, bounds));
        }
        children.push(operation(command, args, warn));
      } else if (marker === LEAF) {
        children.push(leaf(commands.get(i++)));
      } else if (/[0-9]/.test(marker)) {
        const start = i++;
        while (i < spacers.length && /[0-9]/.test(spacers[i])) i++;
        if (spacers[i] === '.' && /[0-9]/.test(spacers[i + 1])) {
          i++;
          while (i < spacers.length && /[0-9]/.test(spacers[i])) i++;
        }
        children.push(symbol(spacers.slice(start, i), 'number'));
      } else {
        const ch = String.fromCodePoint(spacers.codePointAt(i));
        i += ch.length;
        if (/^\p{L}$/u.test(ch)) {
          children.push(symbol(ch));
        } else {
          requireValid("+-−=()|',<>:/*".includes(ch));
          if (ch === '(') brackets.push(')');
          if (ch === ')') requireValid(brackets.pop() === ')');
          if (ch === '|') {
            if (brackets.at(-1) === '|') brackets.pop();
            else brackets.push('|');
          }
          // Косая черта в тексте Docs остаётся знаком, без создания дроби.
          if ("'<>:/*".includes(ch)) {
            requireValid(children.length && !'+-−=(,<>:/*'.includes(spacers[i - 2]));
            if (ch !== "'") requireValid(i < spacers.length && ![stop, CLOSE, END, SEP].includes(spacers[i]) &&
              !'),=<>:/*'.includes(spacers[i]));
          }
          children.push(symbol(ch === '-' ? '−' : ch, 'operator'));
        }
      }
    }
    requireValid(children.length > 0 && brackets.length === 0 && spacers[i] === stop);
    i++;
    return children.length === 1 ? children[0] : { type: 'row', children };
  }

  const tree = sequence(CLOSE, 0);
  requireValid(i === spacers.length);
  return tree;
}

export function readDocsTree(payload, warn) {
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
  return decodeEquation(spacers, styles, warn);
}
