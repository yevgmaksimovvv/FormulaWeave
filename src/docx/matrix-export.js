import { parseFormula } from '../core/index.js';
import { docxOutcome, writerOutcome } from '../core/result.js';
import { text } from '../core/tree.js';
import { inspectTree } from '../core/inspection.js';
import { check, sameBytes, unpack } from './archive.js';
import { formulaDocx } from './sample.js';
import { decodeXml, isMath, parseXml, serialize, walk } from './xml.js';

const main = 'word/document.xml';
const emptyRun = '<m:r><m:rPr><m:nor/></m:rPr><m:t></m:t></m:r>';
const unsupported = 'Не удалось проверить сохранность сетки для LibreOffice. Доступна обычная копия DOCX.';

function readTree(part) {
  const formulas = Array.from(walk(part.root)).filter(node => isMath(node, 'oMath'));
  check(formulas.length === 1, unsupported);
  const parsed = parseFormula(serialize(formulas[0]), 'omml');
  check(!parsed.warnings.length, unsupported);
  return parsed.tree;
}

// Дерево получено повторным чтением проверенной копии. В нём нет ссылок
// на черновик, даже если исходные узлы повторно использовались в разных местах.
function fillCells(tree) {
  const grids = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'matrix' && node.layout === 'matrix') {
      const columns = node.rows[0].length;
      const holes = [];
      for (const [i, row] of node.rows.entries()) {
        check(row.length === columns, unsupported);
        for (const [j, cell] of row.entries()) {
          if (cell.type !== 'row' || cell.children.length !== 0) continue;
          holes.push([i + 1, j + 1]);
          row[j] = text('');
        }
      }
      if (holes.length) grids.push({ rows: node.rows.length, columns, holes });
    }
    for (const child of Object.values(node)) visit(child);
  }
  visit(tree);
  return grids;
}

// Независимая сверка по XML. Допустима только вставка обычного текста
// нулевой длины в пустой m:e непосредственно внутри m:m/m:mr.
function verify(original, part, modified, tree, count) {
  check(original.size === modified.size, unsupported);
  for (const [name, bytes] of original) {
    check(modified.has(name), unsupported);
    if (name !== main) check(sameBytes(bytes, modified.get(name)), unsupported);
  }
  let cursor = 0, inserted = 0;
  const fragments = [];
  for (const node of walk(part.root)) {
    if (!isMath(node, 'e') || node.childNodes.length || !isMath(node.parentNode, 'mr') ||
        !isMath(node.parentNode.parentNode, 'm')) continue;
    const { openEnd, contentEnd, end } = part.span(node);
    check(openEnd === contentEnd && openEnd < end, unsupported);
    fragments.push(part.text.slice(cursor, openEnd), emptyRun);
    cursor = openEnd;
    inserted++;
  }
  fragments.push(part.text.slice(cursor));
  const result = modified.get(main);
  check(inserted === count && sameBytes(new TextEncoder().encode(fragments.join('')), result), unsupported);
  check(JSON.stringify(readTree(parseXml(decodeXml(result)))) === JSON.stringify(tree), unsupported);
}

export function prepareFormulaExport(tree) {
  // Обычная проверка обязательна и для второго варианта. Ошибка в ней
  // возвращается редактору до показа диалога сохранения.
  const bytes = formulaDocx(tree);
  const standard = { bytes, outcome: docxOutcome, writer: null };
  if (!inspectTree(tree, true).emptyCell) return standard;
  try {
    const original = unpack(bytes);
    const part = parseXml(decodeXml(original.get(main)));
    const copy = readTree(part);
    const grids = fillCells(copy);
    if (!grids.length) return standard;
    const count = grids.reduce((sum, grid) => sum + grid.holes.length, 0);
    const adapted = formulaDocx(copy);
    verify(original, part, unpack(adapted), copy, count);
    return { ...standard, writer: { bytes: adapted, grids, count, outcome: writerOutcome } };
  } catch {
    return { ...standard, warning: unsupported };
  }
}
