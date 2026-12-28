import {
  accent, empty, enclosure, fence, fn, fraction, matrix, nary, parseColor, root, row,
  script, style, symbol, text, variants,
} from './tree.js';
import { closing, functions, pairs } from './notation.js';
import {
  checkAttributes, children, content, office, strictOffice, strictWord, word,
} from './xml.js';

function splitRun(value, name) {
  if (name || functions.has(value)) return symbol(value, 'identifier');
  const tokens = value.match(/\p{Nd}+(?:\.\p{Nd}+)?|\s+|./gu) ?? [];
  return row(tokens.map(v => /^\s/u.test(v) ? text(v) : symbol(v)));
}

function operand(parts, index, step) {
  let item = parts[index + step];
  while (item?.type === 'text' && !item.value.trim()) {
    index += step;
    item = parts[index + step];
  }
  if (step === 1 && item?.type === 'symbol' && ['+', '−', '±'].includes(item.value)) item = parts[index + 2];
  while (item?.type === 'style') item = item.body;
  if (!item || item.type === 'text' || empty(item)) return false;
  if (item.type !== 'symbol' || item.kind !== 'operator') return true;
  return (step < 0 ? closing : pairs).has(item.value);
}

function variantOf(font, face, warn) {
  const bold = face === 'b' || face === 'bi', italic = face === 'i' || face === 'bi';
  if (face && !['b', 'bi', 'i', 'p'].includes(face)) warn('Неизвестное начертание OMML опущено.');
  if (font === 'sans-serif') {
    if (italic) return bold ? 'sans-serif-bold-italic' : 'sans-serif-italic';
    return bold ? 'bold-sans-serif' : font;
  }
  if (font === 'script' || font === 'fraktur') return bold ? 'bold-' + font : font;
  if (font && font !== 'roman') {
    if (variants.has(font)) return font;
    warn('Неизвестный математический шрифт OMML опущен.');
  }
  if (bold) return italic ? 'bold-italic' : 'bold';
  return italic ? 'italic' : face === 'p' ? 'normal' : null;
}

const properties = new Map(Object.entries({
  rPr: ['sty', 'scr', 'nor'], fPr: ['type'], radPr: ['degHide'],
  naryPr: ['chr', 'limLoc', 'subHide', 'supHide'], dPr: ['begChr', 'endChr', 'sepChr'],
  accPr: ['chr'], groupChrPr: ['chr', 'pos', 'vertJc'], barPr: ['pos'], phantPr: ['show'],
  borderBoxPr: ['hideTop', 'hideBot', 'hideLeft', 'hideRight', 'strikeBLTR'],
}));

export function readOMML(element, warn) {
  const ns = element.namespaceURI;
  const uprightMod = new WeakSet(), alignmentRuns = new WeakSet();
  if (ns !== office && ns !== strictOffice) throw new Error('В OMML отсутствует или неверно задано пространство имён OfficeMath.');
  const w = ns === office ? word : strictWord;
  const is = (node, key, space = ns) => node.namespaceURI === space && node.localName === key;
  const all = (node, key, space) => children(node).filter(c => is(c, key, space));
  function one(node, key, space) {
    const matches = all(node, key, space);
    if (matches.length > 1) throw new Error(`В «${node.localName}» повторяется элемент «${key}».`);
    return matches[0];
  }
  const value = node => node?.getAttributeNS(node.namespaceURI, 'val') ?? node?.getAttribute('val');
  const settings = node => one(node, node.localName + 'Pr');
  function prop(node, key, defaultValue) {
    const entry = one(settings(node), key);
    if (!entry) return defaultValue;
    const raw = value(entry);
    if (raw != null) return raw;
    warn(`У свойства «${key}» отсутствует значение. Проверьте соответствующий знак.`);
    return '';
  }
  function flag(parent, key, space = ns) {
    const entry = one(parent, key, space);
    if (!entry) return false;
    const raw = value(entry);
    if (raw != null && !['1', 'true', 'on', '0', 'false', 'off'].includes(raw)) {
      warn(`Неизвестное логическое значение «${key}». Свойство применено.`);
    }
    return !['0', 'false', 'off'].includes(raw);
  }
  function unsupported(child) {
    warn(`Свойство OMML «${child.nodeName.slice(0, 40)}» опущено. Сверьте результат с оригиналом.`);
  }
  function inspectSettings(node) {
    const pr = settings(node);
    if (!pr) return;
    checkAttributes(pr, [], warn);
    const allowed = properties.get(pr.localName) ?? [];
    for (const child of children(pr)) {
      if (is(child, 'ctrlPr')) {
        for (const control of children(child)) {
          if (!is(control, 'rPr', w)) unsupported(control);
          else for (const part of children(control)) if (!is(part, 'rFonts', w)) unsupported(part);
        }
      } else if (child.namespaceURI !== ns || !(allowed.includes(child.localName) ||
          is(child, 'aln') && alignmentRuns.has(node))) unsupported(child);
      else {
        checkAttributes(child, ['val'], warn, ns);
        if (children(child).length) unsupported(child);
      }
    }
  }
  function expectParts(node, names) {
    const propertyName = node.localName + 'Pr';
    for (const item of children(node)) {
      if (is(item, propertyName) || names.some(name => is(item, name))) continue;
      if (node.localName === 'r' && is(item, 'rPr', w)) continue;
      unsupported(item);
    }
  }
  function run(node, inName) {
    expectParts(node, ['t']);
    const pr = settings(node), wr = one(node, 'rPr', w);
    const normal = flag(pr, 'nor');
    const bold = flag(wr, 'b', w), italic = flag(wr, 'i', w);
    const face = value(one(pr, 'sty')) ?? (bold ? italic ? 'bi' : 'b' : italic ? 'i' : null);
    let variant = variantOf(value(one(pr, 'scr')), face, warn);
    const rawColor = value(one(wr, 'color', w));
    const color = rawColor === 'auto' ? null : parseColor(rawColor, warn);
    for (const item of children(wr)) {
      if (item.namespaceURI !== w || !['rFonts', 'color', 'b', 'i'].includes(item.localName)) unsupported(item);
    }
    const texts = all(node, 't');
    const joined = texts.map(part => {
      checkAttributes(part, [], warn);
      return content(part);
    }).join('');
    if (variant === 'normal' && inName) variant = null;
    const body = normal ? text(joined) : splitRun(joined, inName);
    const result = variant || color ? style(body, variant, color) : body;
    if (!normal && !inName && joined === 'mod') {
      if (texts.length === 1 && face === 'p' && variant === 'normal' && !flag(pr, 'lit')) {
        uprightMod.add(result);
      } else if (!variant) {
        warn('Роль mod без начертания в OMML неоднозначна. Обозначение сохранено как имя.');
      }
    }
    return result;
  }
  function sequence(node, inName = false, points = null) {
    checkAttributes(node, [], warn);
    const parts = [];
    for (const child of children(node)) {
      if (is(child, 'argPr')) { unsupported(child); continue; }
      if (points && is(child, 'r')) {
        alignmentRuns.add(child);
        if (flag(settings(child), 'aln')) points.push(parts.length);
      }
      const result = read(child, inName);
      if (result.type === 'row') parts.push(...result.children);
      else parts.push(result);
    }
    // У OMML нет отдельного признака роли у прямой надписи mod. Учитываем
    // только самостоятельный математический фрагмент между операндами.
    if (!inName) for (let i = 0; i < parts.length; i++) {
      const current = parts[i];
      if (!uprightMod.has(current)) continue;
      if (!operand(parts, i, -1) || !operand(parts, i, 1)) {
        warn('У прямого mod в OMML не найдены оба операнда. Обозначение оставлено именем.');
        continue;
      }
      warn('Прямое mod между операндами в OMML прочитано как оператор. Проверьте, не было ли это именем.');
      const sign = symbol('mod', 'operator');
      parts[i] = current.color ? style(sign, null, current.color) : sign;
    }
    return points ? parts : row(parts);
  }
  function read(node, inName) {
    if (node.namespaceURI !== ns) {
      warn(`Посторонний элемент «${node.nodeName.slice(0, 40)}» в OMML опущен.`);
      return row([]);
    }
    checkAttributes(node, [], warn);
    inspectSettings(node);
    function arg(key, optional = false) {
      const field = one(node, key);
      if (!field) {
        if (optional) return null;
        throw new Error(`В «${node.localName}» отсутствует обязательный аргумент «${key}».`);
      }
      return sequence(field, key === 'fName' || inName && key === 'e');
    }
    function visible(key, hide) {
      const result = arg(key, true);
      if (flag(settings(node), hide)) {
        if (result && !empty(result)) warn('В OMML есть скрытый аргумент. Его содержимое осталось только в исходнике.');
        return null;
      }
      return empty(result) ? null : result;
    }
    const tag = node.localName;
    switch (tag) {
      case 'r': return run(node, inName);
      case 'f': {
        expectParts(node, ['num', 'den']);
        if (children(node).find(child => is(child, 'num') || is(child, 'den'))?.localName === 'den') {
          warn('В OMML знаменатель записан перед числителем. Сверьте дробь с исходником.');
        }
        let bar = prop(node, 'type', 'bar');
        if (!['bar', 'skw', 'lin', 'noBar'].includes(bar)) {
          warn('Тип дроби OMML не распознан. Показана дробь с горизонтальной чертой.');
          bar = 'bar';
        }
        return fraction(arg('num'), arg('den'), bar);
      }
      case 'rad':
        expectParts(node, ['e', 'deg']);
        if (!one(node, 'deg') && !flag(settings(node), 'degHide')) {
          warn('В OMML нет показателя корня и признака его скрытия. Проверьте корень.');
        }
        return root(arg('e'), visible('deg', 'degHide'));
      case 'sPre': case 'sSub': case 'sSup': case 'sSubSup': {
        const lower = tag !== 'sSup', upper = tag !== 'sSub';
        expectParts(node, ['e', ...(lower ? ['sub'] : []), ...(upper ? ['sup'] : [])]);
        let sub = lower ? arg('sub') : null, sup = upper ? arg('sup') : null;
        if (tag === 'sPre') {
          if (empty(sub) && !empty(sup)) sub = null;
          if (empty(sup) && !empty(sub)) sup = null;
        }
        return script(arg('e'), sub, sup, tag === 'sPre' ? 'pre' : 'side');
      }
      case 'limLow': case 'limUpp': {
        expectParts(node, ['e', 'lim']);
        const base = arg('e'), bound = arg('lim'), low = tag === 'limLow';
        if (base.type === 'script' && base.position === 'limits' && !(low ? base.sub : base.sup)) {
          return { ...base, [low ? 'sub' : 'sup']: bound };
        }
        return script(base, low ? bound : null, low ? null : bound, 'limits');
      }
      case 'func':
        expectParts(node, ['fName', 'e']);
        return fn(arg('fName'), arg('e'));
      case 'nary': {
        expectParts(node, ['sub', 'sup', 'e']);
        // Только отсутствие m:chr задаёт интеграл. Атрибут m:val="" оставляет знак пустым.
        const operator = prop(node, 'chr', '∫');
        const placement = prop(node, 'limLoc', null);
        const position = placement === 'subSup' ? 'side' : placement === 'undOvr' ? 'limits' : undefined;
        if (placement != null && !position) warn('Положение пределов OMML заменено стандартным.');
        return nary(operator, visible('sub', 'subHide'), visible('sup', 'supHide'), arg('e'), position);
      }
      case 'd': {
        expectParts(node, ['e']);
        const pieces = [];
        const separator = prop(node, 'sepChr', '|');
        const fields = all(node, 'e');
        if (!fields.length) throw new Error('В скобках OMML нет аргумента e.');
        if (fields.length > 1 && !['|', '∣'].includes(separator)) {
          warn('Разделители внутри скобок OMML переданы обычными знаками.');
        }
        for (const field of fields) {
          if (pieces.length && separator) pieces.push(symbol(separator === '|' ? '∣' : separator, 'operator'));
          const part = sequence(field);
          if (part.type === 'row' && !empty(part)) pieces.push(...part.children);
          else pieces.push(part);
        }
        return fence(prop(node, 'begChr', '('), row(pieces), prop(node, 'endChr', ')'));
      }
      case 'm':
        expectParts(node, ['mr']);
        return matrix(all(node, 'mr').map(line => {
          checkAttributes(line, [], warn);
          expectParts(line, ['e']);
          return all(line, 'e').map(field => sequence(field));
        }), warn);
      case 'eqArr': {
        expectParts(node, ['e']);
        const lines = all(node, 'e').map(field => {
          const points = [];
          const parts = sequence(field, false, points);
          return { parts, points };
        });
        if (lines.some(line => line.points.length)) {
          if (lines.every(({ parts, points }) => points.length === 1 && points[0] < parts.length)) {
            const rows = lines.map(({ parts, points: [at] }) => [row(parts.slice(0, at)), row(parts.slice(at))]);
            return { ...matrix(rows, warn, 'equations'), aligned: true };
          }
          warn('В строках Word ожидается по одной точке выравнивания перед знаком. Сохранены строки без выравнивания. Сверьте исходник OMML.');
        }
        return matrix(lines.map(({ parts }) => [row(parts)]), warn, 'equations');
      }
      case 'bar': case 'acc': case 'groupChr': {
        expectParts(node, ['e']);
        // Word omits the position of an underbar when saving. The standard's
        // overbar default would silently move that line across the expression.
        const pos = tag === 'bar' ? value(one(settings(node), 'pos')) :
          prop(node, 'pos', tag === 'groupChr' ? 'bot' : 'top');
        if (tag === 'bar' && pos !== 'bot' && pos !== 'top') {
          warn('Положение черты OMML не задано однозначно. Как в Word, черта показана снизу. Сверьте её с оригиналом.');
        }
        const under = tag === 'bar' ? pos !== 'top' : pos === 'bot';
        const mark = tag === 'bar' ? under ? '̲' : '¯' : prop(node, 'chr', tag === 'acc' ? '\u0302' : '⏟');
        return accent(arg('e'), mark, under ? 'under' : 'over');
      }
      case 'borderBox': {
        expectParts(node, ['e']);
        const pr = settings(node), strike = flag(pr, 'strikeBLTR');
        const sides = ['hideTop', 'hideBot', 'hideLeft', 'hideRight'].filter(key => flag(pr, key));
        if (sides.length !== (strike ? 4 : 0)) warn('Нестандартные границы рамки OMML упрощены.');
        return enclosure(arg('e'), strike ? 'cancel' : 'box');
      }
      case 'phant':
        expectParts(node, ['e']);
        return flag(settings(node), 'show') ? arg('e') : enclosure(arg('e'), 'phantom');
      case 'box':
        expectParts(node, ['e']);
        warn('Рамка группировки OMML снята. Проверьте интервалы.');
        return arg('e');
      default:
        warn(`Элемент OMML «${tag.slice(0, 40)}» не поддерживается. Сохранён только текст.`);
        return text(node.textContent);
    }
  }

  if (is(element, 'oMath')) return sequence(element);
  if (!is(element, 'oMathPara')) throw new Error('Ожидался элемент oMath или oMathPara.');
  expectParts(element, ['oMath']);
  inspectSettings(element);
  const equations = all(element, 'oMath').map(field => sequence(field));
  if (!equations.length) throw new Error('В абзаце OMML нет формулы.');
  if (equations.length === 1) return equations[0];
  warn('Несколько выражений абзаца OMML объединены в строки одной формулы.');
  return matrix(equations.map(e => [e]), warn, 'equations');
}
