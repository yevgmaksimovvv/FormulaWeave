import { formatLetters, readLetter } from './alphabet.js';
import {
  accent, checkDepth, empty, enclosure, fence, fn, fraction, isNary, matrix, nary, parseColor, root, row,
  script, style, symbol, text, variants,
} from './tree.js';
import { closing, glyphs, pairs, reverse } from './notation.js';
import { checkAttributes, children, content, escapeXML, mathML } from './xml.js';

const tokenTags = { identifier: 'mi', number: 'mn', operator: 'mo' };
const markFor = reverse(glyphs);
const scriptTags = {
  msub: ['side', true, false], msup: ['side', false, true], msubsup: ['side', true, true],
  munder: ['limits', true, false], mover: ['limits', false, true], munderover: ['limits', true, true],
};
const attributes = {
  math: ['display'], mo: ['fence', 'largeop', 'stretchy', 'accent', 'movablelimits', 'separator'],
  mfrac: ['linethickness', 'bevelled'], mfenced: ['open', 'close', 'separators'],
  mover: ['accent'], munder: ['accentunder'], munderover: ['accentunder', 'accent'],
  menclose: ['notation'], mspace: ['width'],
};
const a = (node, key) => node.getAttribute(key);
const operator = node => node?.type === 'symbol' && node.kind === 'operator';

// Оформление токена не меняет его роль. Снимаем оболочки только для
// распознавания. При сборке выражения сохраняем исходные узлы аргументов.
function plain(node) {
  while (node?.type === 'style') node = node.body;
  return node;
}

function operatorHead(node, warn) {
  const head = plain(node);
  if (node === head) return head;
  // В дереве нельзя окрасить только знак суммы. Стиль уже имеющихся пределов
  // относится к ним, но не должен переходить на следующий за знаком аргумент.
  warn('Отдельное оформление знака оператора MathML опущено. Проверьте его цвет и начертание.');
  const wrappers = [];
  for (let part = node; part !== head; part = part.body) wrappers.push(part);
  const retain = bound => bound && wrappers.reduceRight((item, face) => style(item, face.variant, face.color), bound);
  return { ...head, sub: retain(head.sub), sup: retain(head.sup) };
}

// Идём от аргумента к имени. Например, у суммы перед sin⁡(v) телом служит
// вызов целиком, хотя имя, знак применения и скобки лежат на одном уровне.
function bindArguments(items, properties, warn) {
  const reversed = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const node = items[i], next = reversed.at(-1);
    const head = plain(node), mark = plain(next);
    const role = properties.get(mark);
    if (operator(mark) && mark.value === '⁡' && !role?.separator && role?.fence !== 'true') {
      if (reversed.length < 2 || operator(plain(reversed.at(-2)))) {
        warn('После знака применения функции MathML нет однозначного выражения. Проверьте границы аргумента.');
        reversed.push(node);
        continue;
      }
      if (next !== mark) warn('Отдельное оформление знака применения функции MathML опущено.');
      reversed.pop();
      const body = reversed.pop();
      reversed.push(head.type === 'nary' && empty(head.body) ? { ...operatorHead(node, warn), body } : fn(node, body));
    } else if (head.type === 'nary' && empty(head.body) && next && !operator(mark)) {
      reversed.push({ ...operatorHead(node, warn), body: reversed.pop() });
    } else reversed.push(node);
  }
  return row(reversed.reverse());
}

// У скобок в отдельных mo нет собственного mrow. Закрываем пары стеком до
// связывания аргументов. Длинный плоский ряд не увеличивает глубину вызовов.
function mathSequence(nodes, properties, warn) {
  const stack = [{ items: [] }];
  const unpaired = () => {
    const frame = stack.pop();
    stack.at(-1).items.push(frame.open, ...frame.items);
    warn('Непарная скобка MathML сохранена как отдельный знак.');
  };
  for (const [i, node] of nodes.entries()) {
    const token = plain(node);
    const mark = operator(token) ? token.value : null;
    const role = properties.get(token);
    const explicit = role?.fence;
    if (mark === null || explicit === 'false' || role?.separator) {
      stack.at(-1).items.push(node);
      continue;
    }
    const mayClose = closing.has(mark) || mark === '' && explicit === 'true';
    const mayOpen = pairs.has(mark) || mark === '' && explicit === 'true';
    if (mayClose && !mayOpen) {
      while (stack.length > 1 && ['|', '‖'].includes(stack.at(-1).left)) unpaired();
    }
    const frame = stack.at(-1), left = frame.left;
    const interval = ['(', '['].includes(left) && [')', ']'].includes(mark)
      && frame.items.some(item => operator(plain(item)) && [',', ';'].includes(plain(item).value));
    const outer = frame.explicit && explicit === 'true' && i === nodes.length - 1;
    if (frame.open && mayClose && (pairs.get(left) === mark || interval || outer)) {
      stack.pop();
      if (node !== token || frame.open.type === 'style') {
        warn('Отдельное оформление скобок MathML опущено.');
      }
      stack.at(-1).items.push(fence(left, bindArguments(frame.items, properties, warn), mark));
    } else if (mayOpen) {
      checkDepth(stack.length + 1);
      stack.push({ open: node, left: mark, items: [], explicit: explicit === 'true' });
    } else {
      if (mayClose) warn('Непарная скобка MathML сохранена как отдельный знак.');
      frame.items.push(node);
    }
  }
  while (stack.length > 1) unpaired();
  return bindArguments(stack[0].items, properties, warn);
}

export function readMathML(element, warn) {
  const namespace = element.namespaceURI;
  // Атрибуты принадлежат конкретному mo даже внутри mstyle или mrow.
  // Они нужны только на время разбора и не попадают в публичное дерево.
  const properties = new WeakMap();
  if (namespace && namespace !== mathML) throw new Error('Для MathML задано неверное пространство имён.');
  if (element.localName !== 'math') throw new Error('Ожидался корневой элемент math.');
  function check(node) {
    if (node.namespaceURI !== namespace) throw new Error('Внутри MathML найдено постороннее пространство имён.');
    const extra = Object.hasOwn(attributes, node.localName) ? attributes[node.localName] : [];
    checkAttributes(node, ['mathcolor', 'mathvariant', ...extra], warn);
  }
  function args(node, length) {
    const list = children(node);
    if (length != null && length !== list.length) {
      throw new Error(`Неверное число аргументов у «${node.localName}». Ожидалось ${length}.`);
    }
    return list;
  }
  function seq(node) {
    const elements = args(node);
    if (elements.length === 1 && ['mstyle', 'mrow'].includes(node.localName)) return read(elements[0]);
    return mathSequence(elements.map(read), properties, warn);
  }
  function table(node) {
    const rows = args(node).map(line => {
      check(line);
      if (line.localName !== 'mtr') throw new Error('Ожидалась строка mtr в матрице.');
      return args(line).map(cell => {
        if (cell.localName !== 'mtd') throw new Error('Ожидалась ячейка mtd в матрице.');
        return read(cell);
      });
    });
    return matrix(rows, warn);
  }
  function readScript(node) {
    const [position, hasSub, hasSup] = scriptTags[node.localName];
    const [base, first, second] = args(node, hasSub && hasSup ? 3 : 2).map(read);
    const sub = hasSub ? first : null, sup = hasSup ? second ?? first : null;
    const raw = plain(base);
    if (raw.type === 'nary' && empty(raw.body)) {
      // msub + msup и munder + mover могут по очереди заполнять разные пределы.
      // Вложенные подписи одного вида нельзя заменять последней из них.
      if ((!raw.sub && !raw.sup || raw.position === position) && !(sub && raw.sub || sup && raw.sup)) {
        const head = operatorHead(base, warn);
        return { ...head, sub: sub ?? head.sub, sup: sup ?? head.sup, position };
      }
      warn('У оператора несколько уровней пределов. Они оставлены отдельными индексами.');
      return script(base, sub, sup, position);
    }
    if (position === 'limits' && !(sub && sup)) {
      const key = sub ? 'accentunder' : 'accent';
      const token = plain(first), mark = token.value;
      if (operator(token) && !properties.get(token)?.separator && (a(node, key) === 'true'
        || (a(node, key) !== 'false' && (markFor.has(mark) || /^\p{M}$/u.test(mark))))) {
        if (first !== token) warn('Отдельное оформление знака акцента MathML опущено.');
        const wide = properties.get(token)?.stretchy;
        const value = sub && mark === '_' ? '̲' : wide ? mark : markFor.get(mark) ?? mark;
        return accent(base, value, sub ? 'under' : 'over');
      }
    }
    return script(base, sub, sup, position);
  }
  function multi(node) {
    const [base, ...fields] = args(node);
    if (!base) throw new Error('У mmultiscripts отсутствует основание.');
    let result = read(base), position = 'side';
    for (let i = 0; i < fields.length;) {
      if (fields[i].localName === 'mprescripts') {
        check(fields[i++]);
        position = 'pre';
        continue;
      }
      const part = field => {
        if (!field) throw new Error('Для mmultiscripts требуется пара индексов.');
        if (field.localName !== 'none') return read(field);
        check(field);
        return null;
      };
      const sub = part(fields[i++]), sup = part(fields[i++]);
      if (sub || sup) result = script(result, sub, sup, position);
    }
    return result;
  }
  function readCore(node) {
    const tag = node.localName;
    if (Object.hasOwn(scriptTags, tag)) return readScript(node);
    switch (tag) {
      case 'math': case 'mrow': case 'mstyle': case 'mtd': return seq(node);
      case 'mi': {
        const value = content(node);
        const variant = a(node, 'mathvariant');
        const plain = variant ? Array.from(value, c => {
          const item = readLetter(c);
          return item?.variant === variant ? item.value : c;
        }).join('') : value;
        return symbol(plain, 'identifier');
      }
      case 'mn': return symbol(content(node), 'number');
      case 'mo': {
        const value = content(node);
        const bound = a(node, 'fence'), separator = a(node, 'separator') === 'true';
        const large = isNary(value) || a(node, 'largeop') === 'true';
        if (separator && bound === 'true') {
          warn('Знак MathML отмечен и скобкой, и разделителем. Он прочитан как разделитель.');
        }
        const literal = separator || bound === 'true';
        if (literal && (large || value === '⁡')) {
          warn('Знак оператора MathML отмечен скобкой или разделителем. Применение к аргументу не выполнено.');
        }
        const result = large && !literal
          ? nary(value, null, null, row([])) : symbol(value, 'operator');
        properties.set(result, { fence: bound, separator, stretchy: a(node, 'stretchy') === 'true' });
        return result;
      }
      case 'mtext': return text(content(node));
      case 'mspace': {
        const size = a(node, 'width');
        if (size === '0em' || size === '0') return row([]);
        if (size === 'thinmathspace' || size === '0.167em') return text(' ');
        if (size === '1em') return text(' ');
        warn('Интервал mspace заменён обычным пробелом.');
        return text(' ');
      }
      case 'mfrac': {
        const [num, den] = args(node, 2).map(read);
        const line = a(node, 'linethickness');
        if (line && !/^0(?:px|pt|em|%)?$/.test(line)) warn('Толщина черты дроби заменена стандартной.');
        const bar = a(node, 'bevelled') === 'true' ? 'skw' : line?.startsWith('0') && /^0(?:px|pt|em|%)?$/.test(line) ? 'noBar' : 'bar';
        return fraction(num, den, bar);
      }
      case 'msqrt': return root(seq(node));
      case 'mroot': return root(...args(node, 2).map(read));
      case 'mmultiscripts': return multi(node);
      case 'mfenced': {
        const separators = Array.from((a(node, 'separators') ?? ',').replace(/\s/g, ''));
        const items = [];
        for (const [i, child] of args(node).entries()) {
          if (i && separators.length) {
            const separator = separators[i - 1] ?? separators.at(-1);
            items.push(symbol(separator === '|' ? '∣' : separator));
          }
          items.push(read(child));
        }
        return fence(a(node, 'open') ?? '(', row(items), a(node, 'close') ?? ')');
      }
      case 'mtable': return table(node);
      case 'mphantom': return enclosure(seq(node), 'phantom');
      case 'menclose': {
        const notation = a(node, 'notation');
        if (notation === 'box' || notation === 'updiagonalstrike') {
          return enclosure(seq(node), notation === 'box' ? 'box' : 'cancel');
        }
        warn('Неизвестный способ обрамления menclose опущен.');
        return seq(node);
      }
      case 'semantics': {
        const [main, ...metadata] = args(node);
        if (!main || main.localName.startsWith('annotation')) throw new Error('В semantics нет видимого выражения.');
        if (metadata.length) warn('Перенесено видимое выражение MathML. Дополнительные аннотации опущены.');
        return read(main);
      }
      default:
        warn(`Элемент MathML «${tag.slice(0, 40)}» не поддерживается. Сохранён только текст.`);
        return text(node.textContent);
    }
  }
  function read(node) {
    check(node);
    const body = readCore(node);
    const color = parseColor(a(node, 'mathcolor'), warn);
    let variant = a(node, 'mathvariant');
    if (variant && !variants.has(variant)) {
      warn('Неизвестное начертание MathML опущено.');
      variant = null;
    }
    return variant || color ? style(body, variant, color) : body;
  }
  return read(element);
}

// Все имена тегов и атрибутов задаёт эта функция. Содержимое исходного XML сюда не копируется.
export function writeMathML(tree, warn) {
  const tag = (name, body, attrs = '') => `<${name}${attrs}>${body}</${name}>`;
  const mo = value => tag('mo', escapeXML(value));
  const line = body => tag('mrow', body);
  function indices(node, base) {
    const sub = node.sub ? write(node.sub) : '', sup = node.sup ? write(node.sup) : '';
    if (node.position === 'pre') {
      return tag('mmultiscripts', base + '<mprescripts/>' + (sub || '<none/>') + (sup || '<none/>'));
    }
    if (!sub && !sup) return base;
    const names = node.position === 'limits' ? ['munder', 'mover', 'munderover'] : ['msub', 'msup', 'msubsup'];
    return tag(names[sub && sup ? 2 : sub ? 0 : 1], base + sub + sup);
  }
  function write(node) {
    switch (node.type) {
      case 'row': return line(node.children.map(write).join(''));
      case 'symbol': {
        // У структурной скобки есть собственный узел fence. Обычный знак,
        // например из текстового фрагмента OMML, не должен менять дерево.
        const literal = operator(node) && (pairs.has(node.value) || closing.has(node.value));
        return tag(tokenTags[node.kind], escapeXML(node.value), literal ? ' fence="false"' : '');
      }
      case 'text': return tag('mtext', escapeXML(node.value));
      case 'fraction': {
        if (node.bar === 'lin') warn('Линейная дробь передана в MathML как скошенная.');
        const attrs = node.bar === 'bar' ? '' : node.bar === 'noBar' ? ' linethickness="0"' : ' bevelled="true"';
        return tag('mfrac', write(node.numerator) + write(node.denominator), attrs);
      }
      case 'root': return node.degree ? tag('mroot', write(node.body) + write(node.degree)) : tag('msqrt', write(node.body));
      case 'script': return indices(node, write(node.base));
      case 'nary': return line(indices(node, tag('mo', escapeXML(node.operator), ' largeop="true"')) + write(node.body));
      case 'function': return line(write(node.name) + mo('⁡') + write(node.body));
      case 'fence': {
        const bound = value => tag('mo', escapeXML(value), ' fence="true" stretchy="true"');
        return line(bound(node.left) + write(node.body) + bound(node.right));
      }
      case 'matrix': {
        if (node.aligned) warn('В MathML блок преобразований станет таблицей. При возврате точки выравнивания не сохранятся.');
        else if (node.layout === 'equations') warn('Строки выравнивания представлены таблицей MathML.');
        return tag('mtable', node.rows.map(r => tag('mtr', r.map(c => tag('mtd', write(c))).join(''))).join(''),
          node.aligned ? ' columnalign="right left" columnspacing="0em"' : '');
      }
      case 'accent': {
        const over = node.position === 'over';
        const mark = tag('mo', escapeXML(glyphs.get(node.mark) ?? node.mark),
          ['¯', '→', '←', '↔', '⏞', '⏟', '⏜', '⏝'].includes(node.mark) ? ' stretchy="true"' : '');
        return tag(over ? 'mover' : 'munder', write(node.body) + mark, over ? ' accent="true"' : ' accentunder="true"');
      }
      case 'style': {
        const variant = node.variant ? ` mathvariant="${node.variant}"` : '';
        const color = node.color ? ` mathcolor="${node.color}"` : '';
        if (node.body.type === 'symbol' && node.body.kind === 'identifier') {
          // Браузеры с MathML Core показывают особые начертания через символы Unicode.
          const glyph = formatLetters(node.body.value, node.variant) ?? node.body.value;
          return tag('mi', escapeXML(glyph), variant + color);
        }
        return tag('mstyle', write(node.body), variant + color);
      }
      case 'enclosure':
        if (node.notation === 'phantom') return tag('mphantom', write(node.body));
        return tag('menclose', write(node.body), node.notation === 'box' ? ' notation="box"' : ' notation="updiagonalstrike"');
    }
  }
  return tag('math', write(tree), ` xmlns="${mathML}" display="block"`);
}
