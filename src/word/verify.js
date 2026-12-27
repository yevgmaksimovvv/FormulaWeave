import { parseFormula } from '../core/index.js';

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
    const sent = parseFormula(expected, 'omml').tree;
    const returned = sequence(parseFormula(received, 'omml').tree);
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
