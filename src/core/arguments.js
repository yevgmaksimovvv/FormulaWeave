/** @import { FormulaNode } from '../contracts/tree.js' */

// Обходим только проверенное дерево. Сосед после пустого тела сообщает
// о риске, но не определяет, где заканчивается аргумент.
/** @param {FormulaNode} tree @param {boolean} [detachedOnly] */
export function argumentAdvice(tree, detachedOnly = false) {
  /** @type {Set<string>} */
  const limits = new Set();
  let functions = false;

  /** @param {FormulaNode | null} node @param {boolean} [followed] @returns {boolean} */
  function visit(node, followed = false) {
    if (!node) return false;
    switch (node.type) {
      case 'row': {
        let visible = false;
        for (let i = node.children.length - 1; i >= 0; i--) {
          if (visit(node.children[i], followed || visible)) visible = true;
        }
        return visible;
      }
      case 'style': return visit(node.body, followed);
      case 'symbol': case 'text': return /[^\s\u200B-\u200F\u2060-\u2064\uFEFF]/u.test(node.value);
      case 'fraction': visit(node.numerator); visit(node.denominator); break;
      case 'root': visit(node.degree); visit(node.body); break;
      case 'script': visit(node.base); visit(node.sub); visit(node.sup); break;
      case 'nary': {
        visit(node.sub);
        visit(node.sup);
        const attached = visit(node.body);
        if (detachedOnly ? followed && !attached : attached || followed) limits.add(node.operator);
        break;
      }
      case 'function': {
        visit(node.name);
        const attached = visit(node.body);
        if (detachedOnly ? followed && !attached : attached || followed) functions = true;
        break;
      }
      case 'matrix':
        for (const row of node.rows) for (const cell of row) visit(cell);
        break;
      case 'fence': case 'accent': case 'enclosure': return visit(node.body);
    }
    return true;
  }
  visit(tree);
  const scopes = [];
  if (limits.has('∑')) scopes.push('слагаемого под знаком суммы');
  if (limits.has('∏')) scopes.push('множителя под знаком произведения');
  if (limits.has('∫') || limits.has('∮')) scopes.push('подынтегрального выражения');
  const operators = scopes.length > 0;
  if (functions) scopes.push('аргумента функции');
  if (!scopes.length) return null;
  const subject = functions && operators ? 'Знак оператора и имя функции могут' :
    functions ? 'Имя функции может' : 'Знак оператора может';
  const last = scopes.pop();
  const scope = (scopes.length ? scopes.join(', ') + ' и ' : '') + last + '.';
  return {
    advisory: subject + ' храниться отдельно от выражения. Сверьте границы ' + scope,
    hint: 'После вставки сверьте границы ' + scope,
  };
}
