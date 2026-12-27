import { parseRoot } from '../core/xml-dom.js';
import { check, limits } from './archive.js';

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
export const WS = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
export const MS = 'http://purl.oclc.org/ooxml/officeDocument/math';
export const isWord = (el, name) => (el?.namespaceURI === W || el?.namespaceURI === WS)
  && (!name || el.localName === name);
export const isMath = (el, name) => (el?.namespaceURI === M || el?.namespaceURI === MS)
  && (!name || el.localName === name);
export const attr = (el, name = 'val') => el?.getAttributeNS(el.namespaceURI, name) ?? null;
export const wordChild = (el, name) => el && Array.from(el.children).find(child => isWord(child, name));
export const isAlternative = el => el.namespaceURI === 'http://schemas.openxmlformats.org/markup-compatibility/2006' &&
  el.localName === 'AlternateContent';

// Проверяем все варианты одного уровня свойств. Вложенное содержимое соседних
// строк, ячеек и элементов управления не влияет на свойства их родителя.
export function wordProperties(parent, name) {
  const found = [];
  function collect(node) {
    for (const child of node?.children ?? []) {
      if (isWord(child, name)) found.push(child);
      else if (isAlternative(child)) for (const branch of child.children) collect(branch);
    }
  }
  collect(parent);
  return found;
}

export function ambiguous(parent, nodes) {
  return nodes.length > 1 || (nodes.length === 1 && nodes[0].parentNode !== parent);
}
export const on = el => !!el && !['false', 'off', '0'].includes(attr(el));
export { serialize } from '../core/xml-dom.js';
export const escapeText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function* walk(root) {
  yield root;
  for (let child = root.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) yield* walk(child);
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export function decodeXml(bytes) {
  check(bytes.length <= limits.xml, 'XML-часть DOCX больше 12 МиБ.');
  try {
    return utf8.decode(bytes);
  } catch {
    throw new Error('В документе есть XML не в UTF-8 или с повреждённой кодировкой.');
  }
}

const invalid = 'Некорректная разметка XML.';
const badChars = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u;

function checkEscapes(text) {
  const entity = /&(?:lt|gt|amp|apos|quot|#(?:[0-9]{1,8}|x[0-9a-fA-F]{1,6}));/y;
  for (let i = text.indexOf('&'); i >= 0; i = text.indexOf('&', entity.lastIndex)) {
    entity.lastIndex = i;
    const value = entity.exec(text)?.[0];
    check(value, invalid);
    if (value.startsWith('&#')) {
      const code = Number(value[2] === 'x' ? '0' + value.slice(2, -1) : value.slice(2, -1));
      check(code <= 0x10ffff && !badChars.test(String.fromCodePoint(code)), invalid);
    }
  }
}

// Establish limits before allocating a DOM. Retain the original offsets, including
// CRLF, BOM, character references and quoted ">" in attributes, for surgical edits.
function scan(text, budget) {
  check(!badChars.test(text), invalid);
  const tags = [];
  const stack = [];
  const first = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let i = first;
  while (i < text.length) {
    if (text[i] !== '<') {
      const next = text.indexOf('<', i);
      const data = text.slice(i, next < 0 ? text.length : next);
      check(!data.includes(']]>') && (stack.length || !data.trim()), invalid);
      checkEscapes(data);
      i += data.length;
      continue;
    }
    if (text.startsWith('<!--', i) || text.startsWith('<![CDATA[', i)) {
      const comment = text[i + 2] === '-';
      const end = text.indexOf(comment ? '-->' : ']]>', i + (comment ? 4 : 9));
      check(end >= 0 && (comment ? !text.slice(i + 4, end).includes('--') : stack.length), invalid);
      i = end + 3;
      continue;
    }
    if (text[i + 1] === '?') {
      const end = text.indexOf('?>', i + 2);
      check(end >= 0 && end - i < 2048, invalid);
      const declaration = text.slice(i, end + 2);
      if (/^<\?xml(?:\s|\?)/i.test(declaration)) {
        check(i === first && /^<\?xml\s/.test(declaration), invalid);
        check(!/\bencoding\b/i.test(declaration) || /\bencoding\s*=\s*['"]utf-8['"]/i.test(declaration),
          'Поддерживается только XML в кодировке UTF-8.');
      }
      i = end + 2;
      continue;
    }
    check(text[i + 1] !== '!', 'DTD и объявления сущностей XML запрещены.');
    const start = i++;
    let quote = '';
    let attributes = 0;
    for (; i < text.length; i++) {
      const c = text[i];
      check(c !== '<' && i - start <= 65_536, invalid);
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") {
        quote = c;
        check(++attributes <= 256, 'Слишком много атрибутов XML.');
      } else if (c === '>') break;
    }
    check(i < text.length, invalid);
    const openEnd = ++i;
    const tag = text.slice(start, openEnd);
    checkEscapes(tag);
    if (tag[1] === '/') {
      const span = stack.pop();
      check(span && /^<\/[^\s>]+\s*>$/.test(tag) && tag.slice(2, -1).trimEnd() === span.name, invalid);
      span.contentEnd = start;
      span.end = openEnd;
    } else {
      const name = /^<([^\s/>]+)/.exec(tag)?.[1];
      check(name && name.length <= 512 && (stack.length || !tags.length), invalid);
      check(++budget.count <= limits.elements && stack.length < limits.depth,
        'Слишком много элементов XML или слишком глубокая вложенность.');
      const span = { name, attributes, start, openEnd, contentEnd: openEnd, end: openEnd };
      tags.push(span);
      if (!tag.endsWith('/>')) stack.push(span);
    }
  }
  check(!stack.length && tags.length, invalid);
  return tags;
}

export function parseXml(text, budget = { count: 0 }) {
  check(typeof text === 'string' && text.length <= limits.xml, 'Превышен размер XML.');
  const tags = scan(text, budget);
  const root = parseRoot(text.replace(/^\ufeff/, ''), invalid);
  const spans = new WeakMap();
  let nodes = root.ownerDocument.childNodes.length;
  let i = 0;
  for (const el of walk(root)) {
    nodes += el.childNodes.length + el.attributes.length;
    const tag = tags[i++];
    check(tag?.name === el.nodeName && (!el.prefix || el.namespaceURI), invalid);
    // A parser may collapse attributes with different prefixes but the same expanded name.
    check(tag.attributes === el.attributes.length, invalid);
    const names = new Set();
    for (const a of el.attributes) {
      if (a.name === 'xmlns' || a.prefix === 'xmlns')
        check(a.value.length <= 2048, 'Слишком длинное имя пространства XML.');
      const key = (a.namespaceURI ?? '') + '\u0000' + a.localName;
      check((!a.prefix || a.namespaceURI) && !names.has(key), invalid);
      names.add(key);
    }
    spans.set(el, tag);
  }
  check(i === tags.length, invalid);
  return { text, root, nodes, span: node => spans.get(node) };
}
