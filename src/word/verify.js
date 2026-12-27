import { readOMML } from '../core/omml-input.js';
import { inspectTree } from '../core/inspection.js';
import { checkString, checkTree, hasVisibleText, limits } from '../core/tree.js';
import { children, office, readXML, strictOffice, strictWord, word } from '../core/xml.js';

// Word добавляет описание столбцов при сохранении матрицы. Ядро читает
// ячейки из строк. Для сверки пропускаем только наблюдавшуюся разметку.
function validColumns(node, ns) {
  const is = (el, name) => el?.namespaceURI === ns && el.localName === name;
  const one = (parent, name) => {
    const list = children(parent);
    return list.length === 1 && is(list[0], name) ? list[0] : null;
  };
  const pr = node.parentNode, matrix = pr.parentNode;
  if (!is(pr, 'mPr') || !is(matrix, 'm') || children(pr).filter(el => is(el, 'mcs')).length !== 1) return false;
  const column = one(node, 'mc'), settings = one(column, 'mcPr');
  const fields = children(settings);
  if (fields.length !== 2 || !is(fields[0], 'count') || !is(fields[1], 'mcJc')) return false;
  if ([node, column, settings].some(el => el.attributes.length) ||
      fields.some(el => el.attributes.length !== 1 || children(el).length)) return false;
  const count = fields[0].getAttributeNS(ns, 'val');
  if (!/^[1-9]\d*$/.test(count) || fields[1].getAttributeNS(ns, 'val') !== 'center') return false;
  const rows = children(matrix).filter(el => is(el, 'mr'));
  return rows.length > 0 && rows.every(row => children(row).filter(el => is(el, 'e')).length === Number(count));
}

// При обычном импорте ядро может пропустить неизвестный фрагмент с
// предупреждением. При сверке такой результат не подтверждает вставку.
function checkWarning(warning) {
  if (/^Атрибут «w:rsid(?:R|RPr|Del)» у «r» опущен\.$/.test(warning) ||
      /^Свойство OMML «(?:m:mcs|w:lang|w:noProof)» опущено\. Сверьте результат с оригиналом\.$/.test(warning) ||
      warning === 'Положение черты OMML не задано однозначно. Как в Word, черта показана снизу. Сверьте её с оригиналом.' ||
      warning === 'Прямое mod между операндами в OMML прочитано как оператор. Проверьте, не было ли это именем.') return;
  throw Error();
}

// Пустые m:e матрицы и отдельные аргументы из Docs допустимы.
// Для обязательной позиции проверяем сам аргумент, а не текст всей формулы.
const requiredBody = new Set([
  'rad', 'sSub', 'sSup', 'sSubSup', 'sPre', 'limLow', 'limUpp',
  'eqArr', 'bar', 'acc', 'groupChr', 'phant', 'borderBox',
]);

function requiredArgument(el) {
  const parent = el.parentNode.localName;
  switch (el.localName) {
    case 'num': case 'den': case 'lim': case 'fName': return true;
    case 'sub': case 'sup': return parent !== 'sPre' && parent !== 'nary';
    case 'e': return requiredBody.has(parent);
    default: return false;
  }
}

function checkedTree(xml, forEdit = false, warn = checkWarning) {
  checkString(xml);
  const root = readXML(xml), ns = root.namespaceURI;
  if (forEdit && (ns !== office || root.localName !== 'oMath')) throw Error();
  const tree = readOMML(root, warn);
  checkTree(tree, warn);
  // У Docs выражение после суммы может быть соседним узлом той же строки.
  if (forEdit && inspectTree(tree, true).missing.length) throw Error();
  const w = ns === strictOffice ? strictWord : word;
  let hasContent = false;
  for (const el of Array.from(root.getElementsByTagName('*'))) {
    if (forEdit && el.namespaceURI === ns) {
      if (el.localName === 'm' || el.localName === 't' && hasVisibleText(el.textContent)) hasContent = true;
      if (requiredArgument(el) && !children(el).some(item =>
        item.localName !== 'r' || hasVisibleText(item.textContent))) throw Error();
    }
    if (el.namespaceURI !== ns && el.namespaceURI !== w) throw Error();
    if (el.namespaceURI === ns && el.localName === 'argPr') {
      const parts = children(el);
      if (parts.length > 1 || parts.some(child => child.namespaceURI !== ns ||
          child.localName !== 'argSz' || children(child).length)) throw Error();
    }
    if (el.namespaceURI === ns && el.localName === 'mrPr') throw Error();
    if (el.namespaceURI === ns && el.localName === 'mcs' && !validColumns(el, ns)) throw Error();
    if (el.namespaceURI === w && el.localName !== 'rPr' && children(el).length) throw Error();
    if (el.namespaceURI === ns && el.localName === 'pos' &&
        !['top','bot'].includes(el.getAttributeNS(ns, 'val'))) throw Error();
  }
  if (forEdit && !hasContent) throw Error();
  return tree;
}

// При чтении выделения можно предупредить о потере размера аргумента.
// Это не меняет правил сверки ответа после записи.
export function inspectWordSelection(xml) {
  const warnings = new Set();
  checkedTree(xml, true, warning => {
    if (warning !== 'Свойство OMML «m:argPr» опущено. Сверьте результат с оригиналом.') checkWarning(warning);
    warnings.add(warning);
  });
  return Object.freeze([...warnings]);
}

export const ommlTooLong = `Разметка OMML слишком длинная. Редактор принимает до ${limits.source} кодовых единиц UTF-16.`;

export function checkWordInsert(xml) {
  if (typeof xml === 'string' && xml.length > limits.source) throw Error(ommlTooLong);
  try { checkedTree(xml, true); }
  catch {
    throw Error('Повреждённая или неподдерживаемая структура формулы Office Math. Проверьте обязательные аргументы.');
  }
}

// The returned Word markup can contain extra run properties or merge adjacent
// runs. Compare parsed arguments, coalescing only compatible adjacent leaves.
function sequence(root, normalizeMathAsterisk = false) {
  const values = [];
  function visit(node, variant = null, color = null) {
    if (node.type === 'row') {
      for (const child of node.children) visit(child, variant, color);
    } else if (node.type === 'style') {
      visit(node.body, node.variant ?? variant, node.color ?? color);
    } else if (node.type === 'symbol' || node.type === 'text') {
      if (!node.value) return;
      const previous = values.at(-1);
      let value = node.value.replaceAll('−', '-');
      if (normalizeMathAsterisk && node.type === 'symbol' && node.kind === 'operator') {
        value = value.replaceAll('∗', '*');
      }
      if (previous?.type === node.type && previous.variant === variant && previous.color === color) {
        previous.value += value;
      } else {
        values.push({ type: node.type, variant, color, value });
      }
    } else {
      const current = {};
      for (const [key, value] of Object.entries(node)) {
        if (key === 'rows') current.rows = value.map(row => row.map(cell => sequence(cell, normalizeMathAsterisk)));
        else current[key] = value?.type ? sequence(value, normalizeMathAsterisk) : value;
      }
      values.push(current);
    }
  }
  visit(root);
  return values;
}

export function wordMatch(expected, received) {
  try {
    const sent = checkedTree(expected);
    const returned = sequence(checkedTree(received));
    if (!returned.length) return null;
    const actual = JSON.stringify(returned);
    const original = JSON.stringify(sequence(sent));
    if (original === actual) return 'exact';
    // У Word наблюдалась только замена U+2217 на U+002A. Отдельно
    // исключаем литеральный режим OMML, который ядро не воспроизводит.
    const literal = /<(?:[\w.-]+:)?lit(?:\s|\/?>)/u;
    if (original.includes('∗') && !literal.test(expected) && !literal.test(received) &&
      JSON.stringify(sequence(sent, true)) === actual) return 'asterisk';
  } catch {
    // Повреждённый XML не подтверждает запись.
  }
  return null;
}

export function sameWordEquation(expected, received) {
  return wordMatch(expected, received) !== null;
}
