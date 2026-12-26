import { check, limits, partKey } from './archive.js';
import { visibilityPolicy } from './visibility.js';
import { attr, decodeXml, isWord, on, parseXml, walk, wordChild } from './xml.js';

export const CONTENT = 'http://schemas.openxmlformats.org/package/2006/content-types';
export const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
export const STRICT_OFFICE = 'http://purl.oclc.org/ooxml/officeDocument/relationships/';
export const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const REL_MIME = 'application/vnd.openxmlformats-package.relationships+xml';
const stories = new Map([
  ['header', ['header', 'hdr']], ['footer', ['footer', 'ftr']],
  ['footnotes', ['footnote', 'footnotes']], ['endnotes', ['endnote', 'endnotes']],
  ['comments', ['comment', 'comments']],
]);

function contentTypes(xml, files) {
  const { root } = xml;
  check(root.namespaceURI === CONTENT && root.localName === 'Types', 'Повреждён список типов частей DOCX.');
  const overrides = new Map();
  const defaults = new Map();
  for (const el of root.children) {
    const type = el.getAttribute('ContentType');
    const custom = el.localName === 'Override';
    check(el.namespaceURI === CONTENT && (custom || el.localName === 'Default') && type,
      'Неизвестная запись типа части DOCX.');
    const name = el.getAttribute(custom ? 'PartName' : 'Extension');
    check(name && (custom ? name.startsWith('/') : !/[./\\]/.test(name)), 'Нет имени типа части DOCX.');
    const key = custom ? partKey(name.slice(1)) : name.toLowerCase();
    const map = custom ? overrides : defaults;
    check(!map.has(key), 'Противоречивые объявления типа части DOCX.');
    if (custom) check(files.has(key), 'Заявленная часть отсутствует в DOCX.');
    map.set(key, type);
  }
  return name => overrides.get(partKey(name)) ?? defaults.get(name.split('.').at(-1).toLowerCase()) ?? '';
}

function sourceOf(name) {
  if (name === '_rels/.rels') return '';
  const match = /^(.*\/)?_rels\/([^/]+)\.rels$/.exec(name);
  check(match, 'Некорректное имя файла связей DOCX.');
  return (match[1] ?? '') + match[2];
}

function resolveTarget(owner, target) {
  const path = target.split('#', 1)[0];
  if (!path && owner) return partKey(owner);
  const base = path.startsWith('/') ? [] : owner.split('/').slice(0, -1);
  for (const segment of path.replace(/^\//, '').split('/')) {
    if (segment === '..') {
      check(base.length, 'Связь указывает за пределы пакета DOCX.');
      base.pop();
    } else if (segment !== '.') base.push(segment);
  }
  return partKey(base.join('/'));
}

function relationKind(type) {
  for (const prefix of [OFFICE, STRICT_OFFICE]) {
    if (type.startsWith(prefix)) return type.slice(prefix.length);
  }
  return '';
}

function relationships(files, getType, xml, block, warn) {
  const byOwner = new Map();
  for (const name of files.values()) {
    if (!/\.rels$/i.test(name)) continue;
    check(getType(name) === REL_MIME, 'Некорректный тип файла связей DOCX.');
    const owner = sourceOf(name);
    check(!owner || files.get(partKey(owner)) === owner, 'Файл связей DOCX без исходной части.');
    const { root } = xml(name);
    check(root.namespaceURI === REL && root.localName === 'Relationships', 'Повреждены связи DOCX.');
    const ids = new Set();
    const links = [];
    byOwner.set(owner, links);
    for (const link of root.children) {
      const id = link.getAttribute('Id');
      const target = link.getAttribute('Target');
      const type = link.getAttribute('Type');
      const mode = link.getAttribute('TargetMode') ?? 'Internal';
      check(link.namespaceURI === REL && link.localName === 'Relationship' && id && type && target &&
        !ids.has(id) && ['Internal', 'External'].includes(mode), 'Повреждённая или неоднозначная связь DOCX.');
      ids.add(id);
      const kind = relationKind(type);
      if (/digital-signature|vbaProject/i.test(type)) block('В документе есть цифровая подпись или макросы.');
      if (mode === 'External') {
        check(kind !== 'officeDocument', 'Внешняя основная часть DOCX не поддерживается.');
        if (kind === 'hyperlink') warn('Внешние гиперссылки сохранены. Переходов по ним не было.');
        else block('Документ ссылается на внешнее содержимое. Оно не загружалось.');
        continue;
      }
      const part = files.get(resolveTarget(owner, target));
      check(part && part !== '[Content_Types].xml' && !/\.rels$/i.test(part),
        'Внутренняя связь DOCX указывает на недоступную часть.');
      links.push({ kind, part });
    }
  }
  const main = byOwner.get('')?.filter(link => link.kind === 'officeDocument');
  check(main?.length === 1, 'Нужна единственная внутренняя основная часть DOCX.');
  return { document: main[0].part, links: byOwner.get(main[0].part) ?? [] };
}

const heading = /^(?:heading|заголовок)\s*([1-9])$/iu;
function styleHeadings(styles) {
  const records = new Map();
  for (const el of styles?.children ?? []) {
    if (!isWord(el, 'style') || attr(el, 'type') !== 'paragraph') continue;
    const id = attr(el, 'styleId');
    const name = attr(wordChild(el, 'name'));
    const title = heading.exec(name) ?? heading.exec(id);
    const level = attr(wordChild(wordChild(el, 'pPr'), 'outlineLvl'));
    records.set(id, {
      base: attr(wordChild(el, 'basedOn')),
      level: level !== null ? Number(level) + 1 : title && Number(title[1]),
    });
  }
  return paragraph => {
    const props = wordChild(paragraph, 'pPr');
    const direct = attr(wordChild(props, 'outlineLvl'));
    if (direct !== null) return Number(direct) + 1;
    let id = attr(wordChild(props, 'pStyle'));
    for (let depth = 0; id && depth < 32; depth++) {
      const record = records.get(id);
      if (!record) return Number(heading.exec(id)?.[1]) || 0;
      if (record.level != null) return record.level;
      id = record.base;
    }
    return 0;
  };
}

function checkSettings(root, block) {
  for (const el of walk(root)) {
    if (isWord(el, 'trackRevisions') && on(el)) block('Включена запись исправлений.');
    if (isWord(el, 'writeProtection') || (isWord(el, 'documentProtection') &&
        !['0', 'false', 'off'].includes(attr(el, 'enforcement')))) block('Для документа установлена защита.');
  }
}

// Treat the OPC graph as data. No relationship, instruction or embedded file is executed.
export function readPackage(parts) {
  const files = new Map();
  for (const name of parts.keys()) if (!name.endsWith('/')) files.set(partKey(name), name);
  const warnings = new Set();
  const reasons = new Set();
  const warn = msg => warnings.add(msg);
  const block = msg => reasons.add(msg);
  let length = 0;
  const budget = { count: 0 };
  const xml = name => {
    const bytes = parts.get(name);
    check(bytes, 'Не найдена обязательная часть DOCX.');
    length += bytes.length;
    check(length <= limits.xmlTotal, 'Суммарный размер XML превышает 32 МиБ.');
    return parseXml(decodeXml(bytes), budget);
  };
  const getType = contentTypes(xml('[Content_Types].xml'), files);
  const { document, links } = relationships(files, getType, xml, block, warn);
  const macro = getType(document) === 'application/vnd.ms-word.document.macroEnabled.main+xml';
  check(getType(document) === MIME + 'document.main+xml' || macro, 'Выберите документ Word в формате DOCX.');
  if (macro) block('Документ с макросами доступен только для чтения.');

  const selected = new Map([[document, ['main', 'document']]]);
  for (const { kind, part } of links) {
    if (!stories.has(kind) && !['styles', 'settings'].includes(kind)) continue;
    check(getType(part) === MIME + kind + '+xml', 'Тип части DOCX не соответствует связи.');
    if (stories.has(kind)) selected.set(part, stories.get(kind));
  }
  let styles;
  const sources = new Map();
  for (const name of [document, ...files.values()]) {
    if (name === '[Content_Types].xml' || /\.rels$/i.test(name) || sources.has(name)) continue;
    const type = getType(name);
    if (/^_xmlsignatures\/|\/vbaProject\.bin$/i.test(name) || /digital-signature|macroEnabled|vbaProject/i.test(type))
      block('В документе есть цифровая подпись или макросы.');
    if (!type) warn('Есть части без объявления типа. Они сохраняются без изменений.');
    if (!/\.xml$/i.test(name) && !/(?:\+|\/)xml$/i.test(type)) continue;
    const doc = xml(name);
    if (isWord(doc.root, 'settings')) checkSettings(doc.root, block);
    if (type === MIME + 'settings+xml') check(isWord(doc.root, 'settings'), 'Повреждены параметры Word.');
    if (type === MIME + 'styles+xml') {
      check(isWord(doc.root, 'styles'), 'Повреждены стили Word.');
      if (links.some(link => link.part === name && link.kind === 'styles')) {
        if (styles) block('У документа несколько связанных наборов стилей.');
        styles = doc.root;
      }
    }
    const info = selected.get(name);
    if (info) {
      const [story, expected] = info;
      check(isWord(doc.root, expected), 'Повреждена часть с текстом Word.');
      if (story === 'main') {
        check(Array.from(doc.root.children).filter(el => isWord(el, 'body')).length === 1,
          'В документе Word отсутствует или повторяется основной текст.');
      }
      sources.set(name, { story, doc });
    } else if (Array.from(stories.keys()).some(kind => type === MIME + kind + '+xml')) {
      warn('Есть части текста без связи с основным документом. Они исключены из поиска.');
    }
  }
  check(sources.size === selected.size, 'Не все связанные части документа доступны.');
  return {
    sources, headingLevel: styleHeadings(styles), visibility: visibilityPolicy(styles),
    warnings: [...warnings], readOnly: [...reasons].join(' '),
  };
}
