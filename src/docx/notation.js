import { check } from './archive.js';
import { attr, isMath, on, wordChild } from './xml.js';

const child = (el, name) => el && Array.from(el.children).find(c => isMath(c, name));
const alphabet = s => /\p{Script=Latin}/u.test(s) ? 'Латиница' :
  /\p{Script=Cyrillic}/u.test(s) ? 'Кириллица' :
  /\p{Script=Greek}/u.test(s) ? 'Греческий' : 'Другое';

const styles = new Map([
  ['p', 'Прямое'], ['i', 'Курсив'], ['b', 'Полужирное'], ['bi', 'Полужирный курсив'],
]);

function runFace(run) {
  const pr = child(run, 'rPr');
  const w = wordChild(run, 'rPr');
  const sty = attr(child(pr, 'sty'));
  const scr = attr(child(pr, 'scr'));
  const labels = [];
  if (sty) labels.push(styles.get(sty) || 'Стиль ' + sty);
  if (scr) labels.push('Гарнитура ' + scr);
  for (const [name, yes, no] of [['b', 'Полужирное', 'Без жирного'], ['i', 'Курсив', 'Без курсива']]) {
    const value = wordChild(w, name);
    if (value) labels.push(on(value) ? yes : no);
  }
  const inherited = attr(wordChild(w, 'rStyle'));
  if (inherited) labels.push('Стиль Word ' + inherited);
  if (on(child(pr, 'nor')) || on(child(pr, 'lit'))) labels.push('Обычный текст');
  for (let el = run.parentNode; isMath(el); el = el.parentNode) {
    if (!isMath(el, 'acc')) continue;
    const mark = attr(child(child(el, 'accPr'), 'chr')) || '^';
    labels.push(['\u20d7', '→', '⃖', '←', '↔', '⃡'].includes(mark) ?
      'Вектор ' + mark : 'Акцент ' + mark);
  }
  return labels.join(' · ') || 'По умолчанию';
}

const containers = new Map(Object.entries({
  f: 'Дробь', rad: 'Корень', sSub: 'Нижний индекс', sSup: 'Степень',
  sSubSup: 'Оба индекса', sPre: 'Левые индексы', nary: 'Оператор',
  func: 'Функция', limLow: 'Нижний предел', limUpp: 'Верхний предел',
  d: 'Скобки', m: 'Матрица', eqArr: 'Система', bar: 'Черта',
  acc: 'Акцент', groupChr: 'Групповой знак', box: 'Блок',
  borderBox: 'Рамка', phant: 'Скрытый фрагмент',
}));

function symbolPath(run) {
  const path = [], labels = [];
  for (let el = run.parentNode; isMath(el); el = el.parentNode) {
    const name = el.localName;
    if (!containers.has(name)) continue;
    const pr = child(el, name + 'Pr');
    const chr = attr(child(pr, 'chr'));
    const pos = attr(child(pr, 'pos'));
    path.push(chr == null && pos == null ? name : [name, chr, pos]);
    const side = pos === 'top' ? 'сверху' : pos === 'bot' ? 'снизу' : pos;
    labels.push([containers.get(name), chr, side].filter(Boolean).join(' '));
  }
  return { path: path.reverse(), caption: labels.reverse().join(' → ') };
}

// Каноническая запись сохраняет аргументы, знаки и порядок. Пробел
// внутри слова или числа отличается от отсутствия пробела.
function structure(root, faceFor) {
  const faces = new Set();
  function visit(el) {
    const result = [el.localName, attr(el)];
    let text = '', face = '', literal = false;
    let pendingSpace = false, previousToken = false;
    const startsToken = /^[\p{L}\p{N}\p{M}_]/u;
    const endsToken = /[\p{L}\p{N}\p{M}_]$/u;
    function flush() {
      const value = literal ? text : text.replace(/[ \t\r\n]+/g, ' ')
        .replace(/^ | $/g, '').replace(/ ?([+=−*/<>-]) ?/g, '$1');
      // Разделитель может принадлежать любому из двух начертаний
      // или отдельному фрагменту, содержащему только пробелы.
      const leading = !literal && /^[ \t\r\n]/.test(text);
      if (value) {
        if (previousToken && (pendingSpace || leading) && startsToken.test(value)) {
          result.push(['space']);
        }
        result.push(['text', face, value]);
        faces.add(face);
        previousToken = endsToken.test(value);
        pendingSpace = !literal && /[ \t\r\n]$/.test(text);
      } else if (leading) pendingSpace = true;
      text = '';
    }
    for (const c of el.children) {
      if (!isMath(c) || isMath(c, 'ctrlPr') || isMath(c, 'rPr')) continue;
      if (isMath(c, 'r')) {
        const next = faceFor(c);
        if (next !== face) flush();
        face = next;
        const pr = child(c, 'rPr');
        literal = on(child(pr, 'nor')) || on(child(pr, 'lit'));
        for (const t of c.children) if (isMath(t, 't')) text += t.textContent;
      } else {
        flush();
        previousToken = pendingSpace = false;
        const part = visit(c);
        if (!c.localName.endsWith('Pr') || part.length > 2 || part[1] !== null) result.push(part);
      }
    }
    flush();
    return result;
  }
  const key = JSON.stringify(visit(root));
  const short = el => Array.from((el?.textContent || '').trim().slice(0, 100)).slice(0, 48).join('');
  const label = isMath(root, 'f') ?
    '(' + short(child(root, 'num')) + ')/(' + short(child(root, 'den')) + ')' : short(root);
  return { key, label, face: [...faces].join(' / ') || 'Не определено', alphabet: '' };
}

export function notationReader() {
  const faces = new WeakMap(), paths = new WeakMap();
  const fail = 'Слишком большой объём обозначений. Уточните раздел или структуру.';
  let sourceLeft = 8 * 1024 * 1024, keyLeft = 4 * 1024 * 1024;
  function faceFor(run) {
    if (!faces.has(run)) {
      const face = runFace(run);
      check(face.length <= 512, fail);
      faces.set(run, face);
    }
    return faces.get(run);
  }
  return (unit, symbol, matched, doc) => {
    let result;
    if (symbol) {
      if (!paths.has(unit.node)) paths.set(unit.node, symbolPath(unit.node));
      const { path, caption } = paths.get(unit.node);
      const key = path.length ? JSON.stringify([matched, path]) : matched;
      const face = [faceFor(unit.node), caption].filter(Boolean).join(' · ');
      check(face.length <= 2048, fail);
      result = { key, label: matched, alphabet: alphabet(matched), face };
    } else {
      const span = doc.span(unit.node);
      sourceLeft -= span.end - span.start;
      check(sourceLeft >= 0, fail);
      result = structure(unit.node, faceFor);
    }
    keyLeft -= result.key.length + result.face.length;
    check(result.key.length <= 16384 && keyLeft >= 0, fail);
    return Object.freeze(result);
  };
}
