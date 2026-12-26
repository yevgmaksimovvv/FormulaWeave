import { parseFormula } from '../core/index.js';

// The returned Word markup can contain extra run properties or merge adjacent
// runs. Compare parsed arguments, coalescing only compatible adjacent leaves.
function sequence(root) {
  const values = [];
  function visit(node, variant = null, color = null) {
    if (node.type === 'row') {
      for (const child of node.children) visit(child, variant, color);
    } else if (node.type === 'style') {
      visit(node.body, node.variant ?? variant, node.color ?? color);
    } else if (node.type === 'symbol' || node.type === 'text') {
      if (!node.value) return;
      const previous = values.at(-1);
      const value = node.value.replaceAll('−', '-');
      if (previous?.type === node.type && previous.variant === variant && previous.color === color) {
        previous.value += value;
      } else {
        values.push({ type: node.type, variant, color, value });
      }
    } else {
      const current = {};
      for (const [key, value] of Object.entries(node)) {
        if (key === 'rows') current.rows = value.map(row => row.map(sequence));
        else current[key] = value?.type ? sequence(value) : value;
      }
      values.push(current);
    }
  }
  visit(root);
  return values;
}

export function sameWordEquation(expected, received) {
  try {
    const key = source => JSON.stringify(sequence(parseFormula(source, 'omml').tree));
    return key(expected) === key(received);
  } catch {
    return false;
  }
}
