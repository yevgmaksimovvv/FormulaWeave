import { isAlternative, isMath, isWord, wordProperties, walk } from './xml.js';

const unknown = 'Неизвестный или неоднозначный контейнер формулы.';
const invisible = 'Надпись скрыта или её видимость не удалось подтвердить.';
const changed = 'Область с исправлениями или ограничением правки.';
const blocks = ['w:body', 'w:hdr', 'w:ftr', 'w:footnote', 'w:endnote', 'w:comment', 'w:tc', 'w:txbxContent'];
const inline = ['w:p', 'w:hyperlink'];
const parents = new Map([
  ['w:body', ['w:document']], ['w:footnote', ['w:footnotes']], ['w:endnote', ['w:endnotes']],
  ['w:comment', ['w:comments']], ['w:p', blocks], ['w:tbl', blocks], ['w:tr', ['w:tbl']], ['w:tc', ['w:tr']],
  ['w:r', inline], ['w:hyperlink', ['w:p']], ['w:pict', ['w:r']], ['w:drawing', ['w:r']],
  ['m:oMath', [...inline, 'm:oMathPara']], ['m:oMathPara', inline],
]);
const tag = node => isWord(node) ? 'w:' + node.localName : isMath(node) ? 'm:' + node.localName : '';

// Проверяем всю цепочку владельцев, включая путь к внешнему объекту надписи.
// У уже проверенного w:sdt прозрачно только его содержимое.
export function pathRestriction(node, root, box) {
  while (node !== root) {
    if (isWord(node, 'txbxContent')) {
      if (box?.content !== node) return unknown;
      node = box.container;
      box = box.outer;
      continue;
    }
    let parent = node.parentNode;
    while (isWord(parent, 'sdtContent') && isWord(parent.parentNode, 'sdt')) parent = parent.parentNode.parentNode;
    if (!parents.get(tag(node))?.includes(tag(parent))) return unknown;
    node = parent;
  }
  return '';
}

const propertyOwners = new Map([
  ['tbl', ['tblPr', 'tblGrid']], ['tr', ['trPr', 'tblPrEx']], ['tc', ['tcPr']],
  ['p', ['pPr']], ['r', ['rPr']], ['sdt', ['sdtPr', 'sdtEndPr']],
]);
const revisions = new Set([
  'ins', 'del', 'moveFrom', 'moveTo', 'cellIns', 'cellDel', 'cellMerge', 'numberingChange',
  'rPrChange', 'pPrChange', 'trPrChange', 'tcPrChange', 'tblPrChange', 'tblGridChange',
  'tblPrExChange', 'sectPrChange',
]);

export function hasRevision(properties) {
  for (const node of walk(properties)) {
    if (isWord(node) && revisions.has(node.localName)) return true;
    if (node.namespaceURI === 'http://schemas.microsoft.com/office/word/2010/wordml' &&
        ['conflictIns', 'conflictDel'].includes(node.localName)) return true;
  }
  return false;
}

// Смотрим только в собственные свойства элемента. Исправление одной ячейки
// не относится ко всей строке, как и исправление строки ко всей таблице.
export function revisionRestriction(node) {
  const names = isWord(node) && propertyOwners.get(node.localName);
  return names && names.some(name => wordProperties(node, name).some(hasRevision)) ? changed : '';
}

const vml = 'urn:schemas-microsoft-com:vml';
const wordShape = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const drawing = ['http://schemas.openxmlformats.org/drawingml/2006/', 'http://purl.oclc.org/ooxml/drawingml/'];
const drawn = (node, type, name) => node.localName === name &&
  drawing.some(base => node.namespaceURI === base + type);
const vmlShape = new Set(['shape', 'rect', 'roundrect', 'oval', 'line', 'arc', 'polyline', 'curve']);
const hiddenAttribute = node => Array.from(node.attributes).some(a =>
  a.localName === 'hidden' && !['false', 'off', '0'].includes(a.value.trim().toLowerCase()));

function hiddenVML(node) {
  const style = node.getAttribute('style') ?? '';
  if (hiddenAttribute(node) || style.includes('\\') || style.includes('/*')) return true;
  for (const clause of style.toLowerCase().split(';')) {
    const [property, value] = clause.split(':').map(part => part.trim());
    if (property === 'visibility' && value !== 'visible') return true;
    if (property === 'display' && value?.startsWith('none')) return true;
    if (property === 'mso-hide' && value !== 'none') return true;
  }
  return false;
}

function boxRestriction(content, container) {
  const textbox = content.parentNode;
  const shape = textbox.parentNode;
  if (isWord(container, 'pict')) {
    if (textbox.namespaceURI !== vml || textbox.localName !== 'textbox' ||
        shape.namespaceURI !== vml || !vmlShape.has(shape.localName)) return unknown;
    if (hiddenVML(textbox) || hiddenVML(shape)) return invisible;
    for (let group = shape.parentNode; group !== container; group = group.parentNode) {
      if (group.namespaceURI !== vml || group.localName !== 'group') return unknown;
      if (hiddenVML(group)) return invisible;
    }
    return '';
  }
  if (textbox.namespaceURI !== wordShape || textbox.localName !== 'txbx' ||
      shape.namespaceURI !== wordShape || shape.localName !== 'wsp') return unknown;
  const data = shape.parentNode, graphic = data.parentNode, frame = graphic.parentNode;
  if (!drawn(data, 'main', 'graphicData') || data.getAttribute('uri') !== wordShape ||
      !drawn(graphic, 'main', 'graphic') || frame.parentNode !== container ||
      !['anchor', 'inline'].some(name => drawn(frame, 'wordprocessingDrawing', name))) return unknown;
  const properties = Array.from(frame.children).filter(el => drawn(el, 'wordprocessingDrawing', 'docPr'));
  if (properties.length !== 1 || Array.from(frame.children).some(isAlternative)) return unknown;
  if ([frame, properties[0], graphic, data, shape, textbox].some(hiddenAttribute)) return invisible;
  if (Array.from(shape.children).some(el => ['cNvPr', 'cNvSpPr'].includes(el.localName) && hiddenAttribute(el))) return invisible;
  return '';
}

// Не удваиваем уравнение, если оно есть и в основном, и в запасном
// представлении. Оба варианта всегда остаются защищёнными от изменений.
export function branchForSearch(alternative) {
  for (const branch of alternative.children) {
    for (const node of walk(branch)) if (isMath(node, 'oMath')) return branch;
  }
  return alternative.children[0];
}

export function* textboxes(container, node = container) {
  for (const child of node.children) {
    if (isWord(child, 'txbxContent')) yield { content: child, container, reason: boxRestriction(child, container) };
    else if (isAlternative(child)) {
      const branch = branchForSearch(child);
      if (branch) yield* textboxes(container, branch);
    }
    else yield* textboxes(container, child);
  }
}
