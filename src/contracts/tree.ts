// Необязательный аргумент отсутствует только при явном null.
// Пустая позиция существует в дереве, в том числе внутри матрицы.
export type AbsentArgument = null;
export type EmptyRow = { type: 'row'; children: [] };
export type OptionalArgument = FormulaNode | AbsentArgument;
export type MatrixCell = FormulaNode;
export type ScriptArguments =
  | { sub: FormulaNode; sup: OptionalArgument }
  | { sub: AbsentArgument; sup: FormulaNode };

export type FormulaNode =
  | { type: 'row'; children: FormulaNode[] }
  | { type: 'text'; value: string }
  | { type: 'symbol'; kind: 'number' | 'identifier' | 'operator'; value: string }
  | { type: 'fraction'; numerator: FormulaNode; denominator: FormulaNode; bar: 'bar' | 'skw' | 'lin' | 'noBar' }
  | { type: 'root'; body: FormulaNode; degree: OptionalArgument }
  | ({ type: 'script'; base: FormulaNode; position: 'side' | 'limits' | 'pre' } & ScriptArguments)
  | { type: 'fence'; left: string; body: FormulaNode; right: string }
  | { type: 'accent'; body: FormulaNode; mark: string; position: 'over' | 'under' }
  | { type: 'style'; body: FormulaNode; variant: string | null; color: string | null }
  | { type: 'enclosure'; body: FormulaNode; notation: 'box' | 'cancel' | 'phantom' }
  | { type: 'function'; name: FormulaNode; body: FormulaNode }
  | { type: 'nary'; operator: string; sub: OptionalArgument; sup: OptionalArgument; body: FormulaNode; position: 'side' | 'limits' }
  | { type: 'matrix'; rows: MatrixCell[][]; layout: 'matrix' | 'equations'; aligned?: true };

export type NodeOf<T extends FormulaNode['type']> = Extract<FormulaNode, { type: T }>;
export type Warn = (message: string) => void;
