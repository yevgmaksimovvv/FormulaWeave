/** @import { Warn } from '../contracts/tree.js' */
/** @typedef {ReturnType<typeof parseRoot>} XmlElement */
import { parseRoot } from './xml-dom.js';
import { checkDepth, checkString, limits } from './tree.js';

export const mathML = 'http://www.w3.org/1998/Math/MathML';
export const office = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
export const strictOffice = 'http://purl.oclc.org/ooxml/officeDocument/math';
export const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const strictWord = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
const xmlns = 'http://www.w3.org/2000/xmlns/';
const xml = 'http://www.w3.org/XML/1998/namespace';

const invalidXml = 'Некорректный XML. Проверьте разметку, пространства имён и ссылки на символы.';
function invalid() {
  throw new Error(invalidXml);
}

// Ограничить глубину до создания DOM. В комментариях и CDATA скобки и ссылки — обычный текст.
/** @param {string} input */
function preflight(input) {
  const pieces = [];
  let start = 0;
  for (;;) {
    const opening = input.indexOf('<!', start);
    if (opening === -1) break;
    const close = input.startsWith('<!--', opening) ? '-->' : input.startsWith('<![CDATA[', opening) ? ']]>' : null;
    if (!close) throw new Error('В формулах запрещены DTD, объявления сущностей и внешние ресурсы.');
    const end = input.indexOf(close, opening + 4);
    if (end === -1) invalid();
    pieces.push(input.slice(start, opening));
    start = end + close.length;
  }
  pieces.push(input.slice(start));
  const markup = pieces.join('');
  if (/<\?/.test(markup.replace(/^<\?xml\s[^?]*\?>/, ''))) {
    throw new Error('Инструкции обработки XML в формуле запрещены.');
  }
  if (/&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[\da-fA-F]+);)/.test(markup)) invalid();
  for (const match of markup.matchAll(/&#(x[\da-fA-F]+|\d+);/g)) {
    const value = Number(match[1].startsWith('x') ? '0' + match[1] : match[1]);
    if (value > 0x10ffff) invalid();
    checkString(String.fromCodePoint(value));
  }

  let depth = 0, count = 0;
  for (let i = 0; i < markup.length; i++) {
    if (markup[i] !== '<') continue;
    const end = markup[i + 1] === '/', instruction = markup[i + 1] === '?';
    let attributes = 0;
    for (i++; i < markup.length && markup[i] !== '>'; i++) {
      if (markup[i] === '<') invalid();
      if (markup[i] === '"' || markup[i] === "'") {
        if (++attributes > 128) throw new Error('У элемента XML слишком много атрибутов.');
        i = markup.indexOf(markup[i], i + 1);
        if (i === -1) invalid();
      }
    }
    if (i >= markup.length) invalid();
    if (instruction) continue;
    if (end) {
      if (--depth < 0) invalid();
    } else {
      if (++count > limits.nodes * 2) throw new Error('В формуле слишком много элементов XML.');
      checkDepth(++depth, limits.xmlDepth);
      if (markup[i - 1] === '/') depth--;
    }
  }
  if (depth !== 0) invalid();
}

/** @param {string} value */
export function readXML(value) {
  const input = value.trim();
  preflight(input);
  return parseRoot(input, invalidXml);
}

/** @param {XmlElement | null} element @returns {XmlElement[]} */
export function children(element) {
  /** @type {XmlElement[]} */
  const result = [];
  if (!element) return result;
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) result.push(/** @type {XmlElement} */ (child));
    else if ((child.nodeType === 3 || child.nodeType === 4) && /** @type {typeof child & {data: string}} */ (child).data.trim()) {
      throw new Error(`Внутри «${element.localName}» обнаружен текст вне элемента формулы.`);
    }
  }
  return result;
}

/** @param {XmlElement} element */
export function content(element) {
  for (let node = element.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 1) throw new Error(`В «${element.localName}» допустим только текст.`);
  }
  return element.textContent;
}

/**
 * @param {XmlElement} element
 * @param {readonly string[]} accept
 * @param {Warn} warn
 * @param {string | null} [namespace]
 */
export function checkAttributes(element, accept, warn, namespace = null) {
  for (const attr of Array.from(element.attributes)) {
    if (attr.namespaceURI === xmlns || attr.namespaceURI === xml && attr.localName === 'space') continue;
    if ((!attr.namespaceURI || attr.namespaceURI === namespace) && accept.includes(attr.localName ?? '')) continue;
    warn(`Атрибут «${attr.name.slice(0, 40)}» у «${(element.localName ?? '').slice(0, 40)}» опущен.`);
  }
}

/** @param {string} value */
export function escapeXML(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;').replaceAll('\r', '&#13;');
}
