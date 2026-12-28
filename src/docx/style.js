import { check, limits } from './archive.js';
import { attr, isMath, isWord, MS, W, WS, walk } from './xml.js';

const uncertain = 'Не удалось однозначно определить оформление формулы.';
const prior = new Set(('rStyle rFonts b bCs i iCs caps smallCaps strike dstrike ' +
  'noProof vanish webHidden').split(' '));
const same = 'Цвет уже совпадает с образцом.';

// Патч собирается из исходных срезов. Разметка, полученная из редактора
// или от вызывающего кода, не участвует в записи.
export function stylePatch(record, color) {
  const { item, doc, node, math } = record;
  check(!item.readOnly, item.readOnly);
  check(math && math.runs.length && math.text.trim(), 'В формуле нет текста для оформления.');
  check(typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color), 'Выберите цвет RGB.');
  const after = color.toUpperCase();
  const ns = node.namespaceURI === MS ? WS : W;
  const colors = new Set();
  const edits = [];
  const root = doc.span(node);
  const start = root.openEnd, end = root.contentEnd;
  const props = new Set();
  const leaves = new Set();
  function insert(parent, point, xml) {
    const span = doc.span(parent);
    if (span.end === span.openEnd) {
      check(point === span.openEnd, uncertain);
      edits.push([point - 2, point, '>' + xml + '</' + parent.nodeName + '>']);
    } else edits.push([point, point, xml]);
  }
  for (const host of walk(node)) {
    if (!isMath(host, 'r') && !isMath(host, 'ctrlPr')) continue;
    const children = Array.from(host.children);
    const sets = children.filter(c => isWord(c, 'rPr'));
    check(sets.length <= 1 && (!isMath(host, 'ctrlPr') || children.length === sets.length), uncertain);
    const pr = sets[0];
    const parent = pr || host;
    const declaration = parent.lookupNamespaceURI('w') === ns ? '' : ' xmlns:w="' + ns + '"';
    const value = ' w:val="' + after.slice(1) + '"/>';
    const tag = '<w:color' + declaration + value;
    if (!pr) {
      if (isMath(host, 'ctrlPr')) continue;
      colors.add('Наследуется');
      const first = children.find(c => isMath(c, 't'));
      const point = first ? doc.span(first).start : doc.span(host).contentEnd;
      insert(host, point, '<w:rPr' + declaration + '><w:color' + value + '</w:rPr>');
      continue;
    }
    props.add(pr);
    check(pr.namespaceURI === ns, uncertain);
    const names = new Set();
    let existing, boundary;
    for (const child of pr.children) {
      const name = child.localName;
      check(child.namespaceURI === ns && !child.childNodes.length && !names.has(name), uncertain);
      check(name !== 'rStyle', 'Проверьте цвет, заданный стилем символов в Word.');
      names.add(name);
      leaves.add(child);
      if (name === 'color') existing = child;
      else if (!prior.has(name)) boundary ??= child;
    }
    if (existing) {
      const attributes = Array.from(existing.attributes).filter(a => a.name !== 'xmlns' && a.prefix !== 'xmlns');
      check(attributes.length === 1 && attributes[0].namespaceURI === ns &&
        attributes[0].localName === 'val', 'Цвет темы или сложное оформление требует проверки в Word.');
      const old = attr(existing);
      check(old === 'auto' || /^[0-9a-f]{6}$/i.test(old), uncertain);
      const label = old === 'auto' ? 'Авто' : '#' + old.toUpperCase();
      colors.add(label);
      if (label !== after) {
        const span = doc.span(existing);
        edits.push([span.start, span.end, tag]);
      }
    } else {
      if (isMath(host, 'ctrlPr')) continue;
      colors.add('Наследуется');
      const point = boundary ? doc.span(boundary).start : doc.span(pr).contentEnd;
      insert(pr, point, tag);
    }
  }
  for (const el of walk(node)) {
    if (isWord(el)) check(props.has(el) || leaves.has(el), uncertain);
  }
  check(colors.size === 1, 'Разные цвета внутри формулы могут различать обозначения. Проверьте её отдельно.');
  const before = [...colors][0];
  let cursor = start;
  const chunks = [];
  for (const [at, until, text] of edits.sort((a, b) => a[0] - b[0])) {
    check(cursor <= at && until <= end, uncertain);
    chunks.push(doc.text.slice(cursor, at), text);
    cursor = until;
  }
  chunks.push(doc.text.slice(cursor, end));
  const to = chunks.join('');
  check(root.end - root.start + to.length - (end - start) <= limits.formula,
    'После оформления формула превысит допустимый размер.');
  return { start, end, to, before, after, reason: edits.length ? '' : same };
}

export function styleInfo(record, color) {
  try {
    const { before, after, reason } = stylePatch(record, color);
    return { before, after, reason };
  } catch (error) {
    return { before: '', after: '', reason: error instanceof Error ? error.message : uncertain };
  }
}

// Повторно проверяем реальный результат разбора XML, включая пространство имён.
export function verifyStyle(previous, next, color) {
  const result = stylePatch(next, color);
  check(result.reason === same && result.before === color &&
    previous.math.runs.length === next.math.runs.length &&
    previous.math.runs.every((run, i) => run.text === next.math.runs[i].text),
  'Не удалось проверить оформление. Исходная версия сохранена.');
}
