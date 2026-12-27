// Форма узлов, которые создают функции src/core/tree.js.
export type FormulaNode =
  | { type: 'row'; children: FormulaNode[] }
  | { type: 'text'; value: string }
  | { type: 'symbol'; kind: 'number' | 'identifier' | 'operator'; value: string }
  | { type: 'fraction'; numerator: FormulaNode; denominator: FormulaNode; bar: 'bar' | 'skw' | 'lin' | 'noBar' }
  | { type: 'root'; body: FormulaNode; degree: FormulaNode | null }
  | { type: 'script'; base: FormulaNode; sub: FormulaNode | null; sup: FormulaNode | null; position: 'side' | 'limits' | 'pre' }
  | { type: 'fence'; left: string; body: FormulaNode; right: string }
  | { type: 'accent'; body: FormulaNode; mark: string; position: 'over' | 'under' }
  | { type: 'style'; body: FormulaNode; variant: string | null; color: string | null }
  | { type: 'enclosure'; body: FormulaNode; notation: 'box' | 'cancel' | 'phantom' }
  | { type: 'function'; name: FormulaNode; body: FormulaNode }
  | { type: 'nary'; operator: string; sub: FormulaNode | null; sup: FormulaNode | null; body: FormulaNode; position: 'side' | 'limits' }
  | { type: 'matrix'; rows: FormulaNode[][]; layout: 'matrix' | 'equations' };

export type NodeOf<T extends FormulaNode['type']> = Extract<FormulaNode, { type: T }>;
export type Warn = (message: string) => void;
