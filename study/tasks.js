export const methods = {
  formulaweave: 'FormulaWeave',
  mathlive: 'MathLive',
  word: 'Word',
  docs: 'Google Документы',
  other: 'Другой редактор',
};

export function schedule(order, comparison) {
  const localFirst = order === 1 || order === 3;
  const aFirst = order <= 2;
  return [
    { method: localFirst ? 'formulaweave' : comparison, variant: aFirst ? 'A' : 'B' },
    { method: localFirst ? comparison : 'formulaweave', variant: aFirst ? 'B' : 'A' },
  ];
}

export const builtIn = method => method === 'formulaweave' || method === 'mathlive';

const variants = {
  A: { upper: 'a', add: 3, lower: 'b', start: 4, end: 6 },
  B: { upper: 'm', add: 2, lower: 'n', start: 5, end: 7 },
};

export function sample(variant, edited = false) {
  const { upper, add, lower, start, end } = variants[variant];
  const digit = edited ? end : start;
  const label = `Дробь. В числителе квадратный корень из суммы ${upper} и ${add}. В знаменателе ${lower} минус ${digit}.`;
  return `<math display="block" aria-label="${label}"><mfrac>
    <msqrt><mi>${upper}</mi><mo>+</mo><mn>${add}</mn></msqrt>
    <mrow><mi>${lower}</mi><mo>−</mo><mn>${digit}</mn></mrow>
  </mfrac></math>`;
}

export function change(variant) {
  return `В знаменателе замените ${variants[variant].start} на ${variants[variant].end}`;
}

// Check the requested notation, not the serialized input or algebraic equivalence.
function expression(node, variable, sign, digit) {
  if (node?.type !== 'row' || node.children.length !== 3) return false;
  const [left, op, right] = node.children;
  return [left, op, right].every(part => part.type === 'symbol')
    && left.kind === 'identifier' && left.value === variable
    && op.kind === 'operator' && op.value === sign
    && right.kind === 'number' && right.value === String(digit);
}

export function matches(draft, variant, edited = false) {
  const { upper, add, lower, start, end } = variants[variant];
  const tree = draft.tree;
  return draft.ready && !draft.warnings.length
    && tree?.type === 'fraction' && tree.bar === 'bar'
    && tree.numerator.type === 'root' && tree.numerator.degree === null
    && expression(tree.numerator.body, upper, '+', add)
    && expression(tree.denominator, lower, '−', edited ? end : start);
}
