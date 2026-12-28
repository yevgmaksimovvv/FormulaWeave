import { readLetter } from './alphabet.js';
import {
  accent, checkDepth, empty, enclosure, fence, fn, fraction, isNary, limits, matrix,
  nary, parseColor, root, row, script, style, symbol, text,
} from './tree.js';
import {
  asciiSigns, closing, delimiters, environments, functions, isPrime, keyboardWords, marks, pairs, signs,
  spaces, styles, subChars, supChars, withLimits,
} from './notation.js';

const relation = /^[+−\-±∓=<>≤≥≠≈≡∼≃∝∈∉⊂⊃⊆⊇→←↔⇒⇐⇔,;:⋅×÷*∧∨∪∩]$/u;
const fractionMarks = new Map([['/', 'bar'], ['⁄', 'skw'], ['∕', 'lin'], ['¦', 'noBar']]);
const formatting = new Set(['\\!', '\\displaystyle', '\\textstyle', '\\scriptstyle', '\\scriptscriptstyle']);
const isLetter = c => /^[a-zA-Z]$/.test(c);
const isDigit = c => /^[0-9]$/.test(c);
const isSeparator = value => relation.test(value) || ['&', '@', '\\\\', '\\end', '\\right', '\\bmod'].includes(value);
const ungroup = node => node.type === 'fence' && node.left === '(' && node.right === ')' ? node.body : node;

function stripComments(input, warn, breaks, offsets) {
  const spans = [];
  let start = 0;
  function copy(end) {
    spans.push(input.slice(start, end));
    if (offsets) for (let j = start; j < end; j++) offsets.push(j);
  }
  for (let i = 0; i < input.length; i++) {
    if (input[i] === '\\') {
      if (breaks && input[i + 1] === '\\') breaks.push(i + 2);
      i++;
      continue;
    }
    if (input[i] !== '%') continue;
    warn('Комментарии LaTeX оставлены только в исходнике.');
    copy(i);
    while (i < input.length && !/[\n\r]/.test(input[i])) i++;
    if (input[i] === '\r' && input[i + 1] === '\n') i++;
    start = i + 1;
    // Не склеивать имя команды перед комментарием с переменной следующей строки.
    if (/\\[a-zA-Z]+$/.test(spans.at(-1)) && isLetter(input[start])) {
      spans.push(' ');
      offsets?.push(-1);
    }
  }
  copy(input.length);
  return spans.join('');
}

function tokenize(input, latex) {
  const tokens = [];
  let i = 0, gap = false;
  function add(value, start, end = i) {
    if (tokens.length > limits.nodes * 3) throw new Error('В записи слишком много отдельных знаков.');
    tokens.push({ value, start, end, gap });
    gap = false;
  }
  while (i < input.length) {
    const start = i;
    const c = String.fromCodePoint(input.codePointAt(i));
    i += c.length;
    if (/^[ \r\n\t]$/.test(c)) { gap = true; continue; }
    if (c === '\\') {
      if (isLetter(input[i])) while (isLetter(input[i])) i++;
      else if (i < input.length) i += String.fromCodePoint(input.codePointAt(i)).length;
      const name = input.slice(start + 1, i);
      add(name === 'doubleprime' ? '″' : delimiters.get(name) ?? signs.get(name) ?? '\\' + name, start);
      continue;
    }
    if (!latex && isLetter(c)) {
      while (isLetter(input[i])) i++;
      const word = input.slice(start, i);
      const previous = tokens.at(-1)?.value;
      if (word === 'mod' && gap && previous && !isSeparator(previous)
        && (!pairs.has(previous) || closing.has(previous)) && /\s/u.test(input[i])) add('\\bmod', start);
      else if (keyboardWords.has(word)) add(asciiSigns.get(word) ?? signs.get(word) ?? '\\' + word, start);
      else if (input[i] === '⁡') add(word, start);
      else for (let p = start; p < i; p++) add(input[p], p, p + 1);
      continue;
    }
    if (!latex && isDigit(c)) {
      while (isDigit(input[i])) i++;
      if (input[i] === '.' && isDigit(input[i + 1])) {
        i++;
        while (isDigit(input[i])) i++;
      }
      add(input.slice(start, i), start);
      continue;
    }
    if (!latex) {
      const match = [input.slice(start, start + 3), input.slice(start, start + 2), c]
        .find(s => asciiSigns.has(s));
      if (match) { i = start + match.length; add(asciiSigns.get(match), start); continue; }
    }
    add(c, start);
  }
  return tokens;
}

export function parseLinear(source, format, warn, emptyRowEnds, trace) {
  const latex = format === 'latex' || format === 'mathlive';
  const breaks = emptyRowEnds && [];
  const offsets = trace && latex ? [] : null;
  const cleaned = latex ? stripComments(source, warn, breaks, offsets) : source;
  const input = cleaned.trim();
  if (!input) throw new Error('В записи не осталось математического выражения.');
  const tokens = tokenize(input, latex);
  // Номера переносов не меняются при удалении комментариев. Позиции нужны
  // только при подготовке исходной строки MathLive для редактирования в LaTeX.
  if (breaks) {
    let next = 0;
    for (const t of tokens) if (t.value === '\\\\') t.originalEnd = breaks[next++];
  }
  let i = 0, depth = 0;
  const token = (offset = 0) => tokens[i + offset];
  const peek = (offset = 0) => token(offset)?.value;
  const take = () => tokens[i++]?.value;
  const accept = value => peek() === value && (i++, true);
  const shift = trace ? cleaned.length - cleaned.trimStart().length : 0;
  const original = p => offsets ? offsets[shift + p] : shift + p;
  // После удаления цепочки комментариев из разных частей записи может
  // получиться знакомая команда. Для привязки её имя должно быть непрерывным.
  const splitCommand = offsets && tokens.find(({ start, end }) =>
    input[start] === '\\' && original(end - 1) - original(start) !== end - 1 - start);
  const trustedEnd = splitCommand?.start ?? input.length;
  let opaqueEnd = 0;
  // После первой группы могут идти необязательные аргументы и тело
  // определения. Без сигнатуры команды границу угадывать нельзя.
  function skipOpaque(name) {
    if (!trace || token(-1).start < opaqueEnd) return;
    let j = i;
    if (name !== 'label' || input[tokens[j]?.start] !== '{') {
      opaqueEnd = input.length;
      return;
    }
    let level = 0;
    do {
      const c = input[tokens[j++].start];
      if (c === '{') level++;
      if (c === '}') level--;
    } while (level && j < tokens.length);
    opaqueEnd = tokens[j - 1].end;
  }
  const starts = trace && new WeakMap();
  function canMap(start, end) {
    return start >= opaqueEnd && (end ?? token(-1).end) <= trustedEnd;
  }
  function mark(node, start, end, merged = false) {
    if (trace && canMap(start, end) && (merged || !starts.has(node))) {
      starts.set(node, start);
      trace.node(node, original(start), original((end ?? token(-1).end) - 1) + 1);
    }
    return node;
  }
  function error(message) {
    throw new Error(`${message} Позиция ${(token()?.start ?? input.length) + 1}.`);
  }
  function expect(value) {
    if (!accept(value)) error(`Ожидался знак «${value}».`);
  }
  let omittedFormatting = false;
  function skipFormatting() {
    if (!formatting.has(peek())) return false;
    do take(); while (formatting.has(peek()));
    omittedFormatting = true;
    warn('Команда изменения размера или интервала опущена.');
    return true;
  }
  function nested(read) {
    checkDepth(++depth);
    const node = read();
    depth--;
    return node;
  }
  function rawGroup(open = '{', close = '}') {
    expect(open);
    const start = token(-1).end;
    let level = 1;
    while (peek() != null) {
      const c = take();
      if (input[token(-1).start] !== c) continue;
      if (c === open) level++;
      if (c === close && --level === 0) return input.slice(start, token(-1).start);
    }
    error(`Не закрыта группа «${open}».`);
  }
  function literal(value) {
    return value.replace(/\\(?:textbackslash\{\}|textasciicircum\{\}|textasciitilde\{\}|[{}%&$#_\\])/g, c => {
      if (c === '\\textbackslash{}') return '\\';
      if (c === '\\textasciicircum{}') return '^';
      if (c === '\\textasciitilde{}') return '~';
      return c[1];
    });
  }
  function bracket(open, tokenIsBrace) {
    const close = pairs.get(open);
    const alternatives = open === '[' ? [']', ')'] : open === '(' ? [')', ']'] : [close];
    const body = sequence(alternatives, open === '{' && !tokenIsBrace);
    if (!alternatives.includes(peek())) error(`Не закрыта скобка «${open}».`);
    const right = take();
    if (right !== close && !(body.type === 'row' && body.children.some(x => [',', ';'].includes(x.value)))) {
      error(`Скобки «${open}» и «${right}» не образуют пару.`);
    }
    const grouping = open === '〖' || (open === '{' && tokenIsBrace && right === '}');
    return grouping ? body : fence(open, body, right);
  }
  function delimiter() {
    const c = take();
    if (c === '.') return '';
    if (pairs.has(c) || closing.has(c) || ['/', '∣', '↑', '↓', '<', '>'].includes(c)) return c;
    error('Ожидалась скобка или точка для открытой стороны.');
  }
  function matrixBody(stops, split, nextLine, layout = 'matrix', aligned = false) {
    const rows = [];
    let line = [];
    for (;;) {
      line.push(sequence([...stops, ...split, ...nextLine]));
      if (split.includes(peek())) {
        if (layout === 'equations') error('В каждой строке допустим один столбец. Для самого знака & используйте \\&.');
        take();
        continue;
      }
      rows.push(line);
      line = [];
      if (!nextLine.includes(peek())) break;
      const separator = take();
      if (separator !== '\\\\') continue;
      // В исходном LaTeX завершающий перенос gathered необязателен. Поле
      // MathLive выдаёт его после удаления последней буквы в отдельной строке.
      const endOfEnvironment = peek() === '\\end' && format !== 'mathlive';
      if (stops.includes(peek()) && (layout === 'matrix' || endOfEnvironment)) break;
      if (layout === 'equations' && peek() === '\\end') emptyRowEnds?.push(token(-1).originalEnd);
      if ((layout === 'equations' || aligned) && (peek() === '[' || peek() === '*')) {
        error('Неоднозначный перенос строки. Заключите начало следующей строки в группу или уберите параметр переноса.');
      }
      // Начало строки может быть параметром переноса. Смотрим на исходный
      // знак, чтобы сохранить привязку для явной скобки \lbrack.
      if (trace && layout === 'matrix' && ['[', '*'].includes(input[token()?.start])) opaqueEnd = input.length;
    }
    return matrix(rows, warn, layout);
  }
  function substack() {
    // Разделители читаются на текущем уровне. Вложенные группы и окружения
    // сами потребляют свои скобки и переносы строк.
    if (input[token()?.start] !== '{') error('Для \\substack нужна группа в фигурных скобках.');
    expect('{');
    const body = matrixBody(['}'], ['&'], ['\\\\'], 'equations');
    if (input[token()?.start] !== '}') error('Не закрыта группа \\substack.');
    expect('}');
    return body;
  }
  function matrixWithFence(name, body) {
    const [left, right] = environments.get(name) ?? ['', ''];
    return left || right ? fence(left, body, right) : body;
  }
  function environment() {
    const raw = rawGroup();
    const name = raw.trim();
    // Разбор как таблицы не подтверждает, что содержимое математическое.
    if (trace && !environments.has(raw) && raw !== 'equation') opaqueEnd = input.length;
    if (!environments.has(name)) warn(`Окружение «${name.slice(0, 40)}» прочитано как таблица. Проверьте разметку.`);
    if (name === 'array') {
      rawGroup();
      warn('Настройки выравнивания столбцов array опущены.');
    }
    if (name === 'aligned' && input[token()?.start] === '[') {
      error('Параметр положения aligned не поддерживается. Для обычной скобки в начале строки используйте группу.');
    }
    if (['split', 'smallmatrix'].includes(name)) warn('В таблице не перенесены интервалы и выравнивание.');
    const body = matrixBody(['\\end'], ['&'], ['\\\\'], name === 'gathered' ? 'equations' : 'matrix', name === 'aligned');
    expect('\\end');
    if (rawGroup().trim() !== name) error('Названия начала и конца окружения не совпадают.');
    if (name === 'aligned') {
      if (body.rows.every(line => line.length === 2)) return { ...body, layout: 'equations', aligned: true };
      warn('В aligned поддерживается одна точка выравнивания в каждой строке. Сохранены ячейки таблицы без выравнивания.');
    }
    return matrixWithFence(name, body);
  }
  function keyboardMatrix(name) {
    const open = take();
    if (!['(', '{'].includes(open)) error('После обозначения матрицы нужны скобки.');
    const close = pairs.get(open);
    const equations = name === 'gathered' || name === 'eqarray';
    const split = equations ? [] : format === 'ascii' ? [',', '&'] : ['&'];
    const body = matrixBody([close], split, [';', '@', '\\\\'], equations ? 'equations' : 'matrix');
    expect(close);
    return matrixWithFence(name, body);
  }
  function arrayMatrix() {
    const rows = [];
    do {
      expect('[');
      const line = [];
      do line.push(sequence([',', ']'])); while (accept(','));
      expect(']');
      rows.push(line);
    } while (accept(','));
    expect(']');
    return fence('[', matrix(rows, warn), ']');
  }
  function argument() {
    if (!peek() || closing.has(peek()) && !pairs.has(peek()) || ['&', '\\\\', '\\end', '\\right'].includes(peek())) {
      error('Не хватает аргумента формулы.');
    }
    if (!latex && ['-', '−', '+'].includes(peek())) {
      const sign = symbol(take());
      return row([sign, nested(argument)]);
    }
    const value = atom(true);
    return latex ? value : ungroup(value);
  }
  function tuple() {
    expect('(');
    const first = sequence([',', '&', ')']);
    if (!(accept(',') || accept('&'))) error('Разделите два аргумента запятой.');
    const second = sequence([')']);
    expect(')');
    return [first, second];
  }
  function radical(value) {
    let degree = value === '∛' ? symbol('3') : value === '∜' ? symbol('4') : null;
    if (!degree && accept('[')) {
      degree = sequence([']']);
      expect(']');
    }
    if (!latex && accept('(')) {
      let body = sequence(['&', ')']);
      if (accept('&')) {
        degree = body;
        body = sequence([')']);
      }
      expect(')');
      return root(body, degree);
    }
    return root(argument(), degree);
  }
  // В одной позиции две метки prime образуют двойной штрих. Не помещаем
  // второй штрих в показатель первого при чтении группы {\prime\prime}.
  function primes(first) {
    let count = first === '″' ? 2 : 1;
    while (isPrime(peek())) count += take() === '″' ? 2 : 1;
    const marks = Array.from({ length: Math.floor(count / 2) }, () => symbol('″'));
    if (count % 2) marks.push(symbol('′'));
    return row(marks);
  }
  function scripts(position, allowPrime = true) {
    let sub = null, sup = null;
    let exponent;
    if (accept('\\limits')) position = 'limits';
    else if (accept('\\nolimits')) position = 'side';
    while (peek() != null) {
      const c = peek();
      if (isPrime(c) && allowPrime) {
        if (sup) error('После верхнего индекса неоднозначен штрих. Заключите основание в группу.');
        sup = primes(take());
        continue;
      }
      const chars = subChars.has(c) ? subChars : supChars.has(c) ? supChars : null;
      if (!chars && c !== '_' && c !== '^') break;
      const lower = c === '_' || chars === subChars;
      if (lower ? sub : sup) error('Повторный индекс. Заключите вложенный индекс в группу.');
      let part;
      if (chars) {
        const items = [];
        while (chars.has(peek())) {
          const value = chars.get(take());
          if (isDigit(value) && items.at(-1)?.kind === 'number') items.at(-1).value += value;
          else items.push(symbol(value));
        }
        part = row(items);
      } else {
        take();
        const first = i;
        part = argument();
        if (trace && !lower && part.type === 'symbol' && /^[0-9]+$/.test(part.value)) {
          const grouped = input[tokens[first].start] === '{';
          const start = tokens[first + Number(grouped)].start;
          const end = tokens[i - 1 - Number(grouped)].end;
          exponent = { start, end, grouped };
        }
      }
      if (lower) sub = part;
      else sup = part;
    }
    return { sub, sup, position, exponent };
  }
  function application(value, large) {
    const position = large ? undefined : withLimits.has(value) ? 'limits' : 'side';
    const bounds = scripts(position);
    skipFormatting();
    const explicit = accept('▒') || accept('\\of') || accept('⁡');
    let body = row([]);
    if (explicit) body = peek() === '(' ? argument() : factor();
    else if (peek() && !isSeparator(peek()) && !fractionMarks.has(peek()) && !closing.has(peek())) body = factor();
    if (!latex && !explicit && (large || withLimits.has(value)) && !empty(body)) {
      while (fractionMarks.has(peek()) && !token().gap) body = quotient(body, []);
    }
    if (large) return nary(value, bounds.sub, bounds.sup, body, bounds.position);
    const name = symbol(value, 'identifier');
    return fn(bounds.sub || bounds.sup ? script(name, bounds.sub, bounds.sup, bounds.position) : name, body);
  }
  function command(name) {
    if (functions.has(name)) return application(name, false);
    if (styles.has(name)) return style(argument(), styles.get(name));
    if (marks.has(name)) return accent(argument(), marks.get(name), name.startsWith('under') ? 'under' : 'over');
    if (spaces.has(name)) return text(spaces.get(name));
    if (environments.has(name)) return keyboardMatrix(name);
    if (['%', '&', '#', '_', '$', '^', '~', '/'].includes(name)) return symbol(name);
    switch (name) {
      case 'sqrt': return radical();
      case 'bmod': return symbol('mod', 'operator');
      case 'root': {
        const [degree, body] = tuple();
        return root(body, degree);
      }
      case 'frac': case 'dfrac': case 'tfrac': case 'cfrac': case 'binom': case 'dbinom': case 'tbinom': {
        const [a, b] = !latex && peek() === '(' ? tuple() : [argument(), argument()];
        return name.endsWith('binom') ? fence('(', fraction(a, b, 'noBar'), ')') : fraction(a, b);
      }
      case 'genfrac': {
        const left = rawGroup(), right = rawGroup(), line = rawGroup(), size = rawGroup();
        if (size || (line && line !== '0pt')) warn('Толщина черты или размер дроби заменены стандартными.');
        const part = fraction(argument(), argument(), line === '0pt' ? 'noBar' : 'bar');
        return left || right ? fence(left, part, right) : part;
      }
      case 'begin': return environment();
      case 'substack': return substack();
      case 'eqarray': return keyboardMatrix(name);
      case 'left': case 'mleft': {
        const left = delimiter();
        const body = sequence(['\\right', '\\mright'], left === '{');
        if (!(accept('\\right') || accept('\\mright'))) error('Не найдена правая граница \\right.');
        return fence(left, body, delimiter());
      }
      case 'middle': {
        const mark = delimiter();
        return symbol(mark === '|' ? '∣' : mark);
      }
      case 'abs': case 'norm': {
        const bar = name === 'abs' ? '|' : '‖';
        return fence(bar, argument(), bar);
      }
      case 'text': case 'textrm': case 'mbox': {
        const raw = !latex && peek() === '(' ? rawGroup('(', ')') : rawGroup();
        return text(literal(raw));
      }
      case 'operatorname': {
        accept('*');
        return application(literal(rawGroup()), false);
      }
      case 'color': case 'textcolor': {
        const model = peek() === '[' ? rawGroup('[', ']') : null;
        const raw = rawGroup();
        const color = parseColor(raw, warn);
        if (model && model !== 'HTML') warn('Цветовая модель не поддерживается. Проверьте цвет.');
        if (name === 'color' && peek() !== '{') warn('Цвет применён только к ближайшему аргументу.');
        const body = argument();
        return color ? style(body, null, color) : body;
      }
      case 'overset': case 'stackrel': case 'underset': {
        const label = argument(), base = argument();
        return name === 'underset' ? script(base, label, null, 'limits') : script(base, null, label, 'limits');
      }
      case 'boxed': case 'cancel': case 'phantom':
        return enclosure(argument(), name === 'boxed' ? 'box' : name);
      case 'placeholder':
        warn('В формуле есть незаполненное поле редактора.');
        if (peek() === '[') rawGroup('[', ']');
        return peek() === '{' ? argument() : row([]);
      case 'backslash': return symbol('\\');
      case 'right': case 'mright': case 'end':
        error('Неожиданный конец группы.');
        break;
      default:
        skipOpaque(name);
        warn(`Неизвестная команда «\\${name.slice(0, 40)}» сохранена как текст.`);
        return text('\\' + name);
    }
  }
  function atom(argumentGroup = false) {
    const start = token()?.start;
    const result = nested(() => {
      // В обязательной позиции пропуск отдельного токена сдвинул бы границы
      // аргументов. В фигурных скобках оформление разбирается внутри sequence.
      if (formatting.has(peek())) error('Команда оформления не заменяет аргумент. Заключите выражение в фигурные скобки.');
      const current = token();
      const c = take();
      if (c == null) error('Не хватает аргумента формулы.');
      if (isPrime(c)) return primes(c);
      if (c === '■' || c === '█') return keyboardMatrix(c === '█' ? 'gathered' : 'matrix');
      if (['√', '∛', '∜'].includes(c)) return radical(c);
      if (isNary(c)) return application(c, true);
      if (c.startsWith('\\')) return command(c.slice(1));
      if (c === '"' && !latex) {
        let content = '';
        let start = current.end;
        while (peek() != null) {
          const t = token();
          take();
          if (t.value !== '"') continue;
          content += input.slice(start, t.start);
          if (token()?.gap || !accept('"')) return text(content);
          content += '"';
          start = token(-1).end;
        }
        error('Не закрыты кавычки текста.');
      }
      if (!latex && c === '[' && peek() === '[') return arrayMatrix();
      if (pairs.has(c)) return bracket(c, (argumentGroup || format !== 'unicodemath') && input[current.start] === '{');
      if (closing.has(c)) error(`Лишняя закрывающая скобка «${c}».`);
      if (c === '^' || c === '_' || subChars.has(c) || supChars.has(c)) error('Не указано основание индекса.');
      if (c === '▒' || c === '⁡') error('Не указана функция или оператор перед аргументом.');
      if (/^\s$/u.test(c)) return text(c);
      const styled = !latex && readLetter(c);
      if (styled) return style(symbol(styled.value), styled.variant);
      return symbol(c);
    });
    return mark(result, start);
  }
  function factor() {
    const start = token()?.start;
    let node = atom();
    while (/^\p{M}$/u.test(peek() ?? '')) node = mark(accent(node, take()), start);
    const position = node.type === 'accent' && ['⏞', '⏟'].includes(node.mark) ? 'limits' : 'side';
    const canPrime = node.type !== 'symbol' || !(isSeparator(node.value) || node.value === 'mod');
    const { sub, sup, position: place, exponent } = scripts(position, canPrime);
    if (sub || sup) {
      if (empty(node) && peek() && !closing.has(peek()) && !isSeparator(peek())) {
        node = script(atom(), sub, sup, 'pre');
      } else {
        node = script(node, sub, sup, place);
        if (exponent && canMap(start) && place === 'side' && !empty(node.base)) {
          trace.exponent(sup, original(exponent.start), original(exponent.end - 1) + 1, exponent.grouped);
        }
      }
      mark(node, start);
    }
    if (accept('⁡')) node = fn(node, peek() === '(' ? argument() : nested(factor));
    return node;
  }
  function quotient(numerator, stop) {
    const bar = fractionMarks.get(take());
    const parts = [];
    if (['-', '−', '+'].includes(peek())) parts.push(symbol(take()));
    if (!peek() || stop.includes(peek()) || isSeparator(peek()) || fractionMarks.has(peek())) {
      error('Не указан знаменатель дроби.');
    }
    do parts.push(factor());
    while (peek() && !token().gap && !stop.includes(peek()) && !isSeparator(peek())
      && !fractionMarks.has(peek()) && !closing.has(peek()));
    return fraction(ungroup(numerator), ungroup(row(parts)), bar);
  }
  function sequence(stop = [], set = false) {
    const first = token()?.start;
    const nodes = [];
    let start = 0;
    while (peek() != null && !stop.includes(peek())) {
      const separated = skipFormatting();
      if (peek() == null || stop.includes(peek())) break;
      const c = peek();
      if (set && c === '|' && nodes.length && !isSeparator(nodes.at(-1).value)) {
        take();
        nodes.push(symbol('∣'));
        start = nodes.length;
        continue;
      }
      if (!latex && fractionMarks.has(c)) {
        if (nodes.length <= start) error('Не указан числитель дроби.');
        nodes.push(quotient(row(nodes.splice(start)), stop));
        continue;
      }
      if (!separated && latex && c === '.' && nodes.at(-1)?.kind === 'number' && !nodes.at(-1).value.includes('.')
        && !token().gap && isDigit(peek(1)) && !token(1).gap) {
        nodes.at(-1).value += take();
        if (trace) mark(nodes.at(-1), starts.get(nodes.at(-1)), undefined, true);
        continue;
      }
      if (token().gap) start = nodes.length;
      const afterNumber = !separated && latex && !token().gap && isDigit(c) && nodes.at(-1)?.kind === 'number'
        && (isDigit(peek(-1)) || peek(-1) === '.');
      const end = token().end;
      const node = factor();
      if (afterNumber && node.type === 'script' && node.base.kind === 'number') {
        // У 15″ и 15^\circ основание индекса — всё число.
        const previous = nodes.pop();
        node.base = symbol(previous.value + node.base.value, 'number');
        if (trace) {
          mark(node.base, starts.get(previous), end);
          mark(node, starts.get(previous), undefined, true);
        }
        nodes.push(node);
      } else if (!separated && latex && !token(-1).gap && node.kind === 'number' && nodes.at(-1)?.kind === 'number') {
        nodes.at(-1).value += node.value;
        if (trace) mark(nodes.at(-1), starts.get(nodes.at(-1)), undefined, true);
      } else nodes.push(node);
      if (isSeparator(c)) start = nodes.length;
    }
    const result = row(nodes);
    return nodes.length > 1 ? mark(result, first) : result;
  }

  const tree = sequence();
  if (omittedFormatting && empty(tree)) throw new Error('В формуле есть только оформление. Введите выражение.');
  return tree;
}
