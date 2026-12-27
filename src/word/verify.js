import { readOMML } from '../core/omml-input.js';
import { checkString, checkTree } from '../core/tree.js';
import { children, readXML, strictOffice, strictWord, word } from '../core/xml.js';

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

function checkedTree(xml) {
  checkString(xml);
  const root = readXML(xml), ns = root.namespaceURI;
  const tree = readOMML(root, checkWarning);
  checkTree(tree, checkWarning);
  const w = ns === strictOffice ? strictWord : word;
  for (const el of Array.from(root.getElementsByTagName('*'))) {
    if (el.namespaceURI !== ns && el.namespaceURI !== w) throw Error();
    if (el.namespaceURI === ns && el.localName === 'mrPr') throw Error();
    if (el.namespaceURI === ns && el.localName === 'mcs' && !validColumns(el, ns)) throw Error();
    if (el.namespaceURI === w && el.localName !== 'rPr' && children(el).length) throw Error();
    if (el.namespaceURI === ns && el.localName === 'pos' &&
        !['top','bot'].includes(el.getAttributeNS(ns, 'val'))) throw Error();
  }
  return tree;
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
