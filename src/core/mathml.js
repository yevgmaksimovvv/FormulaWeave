import { formatLetters, readLetter } from './alphabet.js';
import {
  accent, empty, enclosure, fence, fn, fraction, isNary, matrix, nary, parseColor, root, row,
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
const op = (node, value) => node?.kind === 'operator' && node.value === value;

function mathSequence(nodes) {
  // Скобки, знак функции и следующий за оператором аргумент заданы соседними элементами.
  const first = nodes[0], last = nodes.at(-1);
  if (nodes.length > 1 && first.kind === 'operator' && last.kind === 'operator'
    && (first.value === '' || pairs.has(first.value)) && (last.value === '' || closing.has(last.value))) {
    // Одинаковая пара по краям ещё не гарантирует, что скобки внешние, например (a)+(b).
    let level = 1;
    for (const item of nodes.slice(1, -1)) {
      if (item.kind !== 'operator') continue;
      if (item.value === last.value) level--;
      else if (item.value === first.value) level++;
      if (level === 0) break;
    }
    if (level === 1) return fence(first.value, row(nodes.slice(1, -1)), last.value);
  }
  const parts = [];
  for (let i = 0; i < nodes.length; i++) {
    const item = nodes[i], next = nodes[i + 1];
    if (op(next, '⁡')) {
      const arg = nodes[i + 2] ?? row([]);
      i += 2;
      parts.push(fn(item, arg));
    } else if (item.type === 'nary' && empty(item.body) && next && !(next.kind === 'operator' && !isNary(next.value))) {
      parts.push({ ...item, body: next });
      i++;
    } else parts.push(item);
  }
  return row(parts);
}

export function readMathML(element, warn) {
  const namespace = element.namespaceURI;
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
    return mathSequence(args(node).map(read));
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
    if (base.type === 'nary' && empty(base.body)) {
      // msub + msup и munder + mover могут по очереди заполнять разные пределы.
      // Вложенные подписи одного вида нельзя заменять последней из них.
      if ((!base.sub && !base.sup || base.position === position) && !(sub && base.sub || sup && base.sup)) {
        return { ...base, sub: sub ?? base.sub, sup: sup ?? base.sup, position };
      }
      warn('У оператора несколько уровней пределов. Они оставлены отдельными индексами.');
      return script(base, sub, sup, position);
    }
    if (position === 'limits' && !(sub && sup)) {
      const key = sub ? 'accentunder' : 'accent';
      const mark = first.value;
      if (first.kind === 'operator' && (a(node, key) === 'true'
        || (a(node, key) !== 'false' && (markFor.has(mark) || /^\p{M}$/u.test(mark))))) {
        const wide = a(children(node)[1], 'stretchy') === 'true';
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
        return isNary(value) || a(node, 'largeop') === 'true'
          ? nary(value, null, null, row([])) : symbol(value, 'operator');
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
      case 'symbol': return tag(tokenTags[node.kind], escapeXML(node.value));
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
        if (node.layout === 'equations') warn('Строки выравнивания представлены таблицей MathML.');
        return tag('mtable', node.rows.map(r => tag('mtr', r.map(c => tag('mtd', write(c))).join(''))).join(''));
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
        if (node.body.kind === 'identifier') {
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
