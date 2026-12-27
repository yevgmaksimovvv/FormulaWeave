import type { FormulaNode } from './tree.js';

export type SourceUnit = 'utf8' | 'utf16';

// Оба смещения отсчитываются от начала полной записи. Конец не входит в диапазон.
export type SourceRange = Readonly<{
  version: string;
  nodeId: number;
  unit: SourceUnit;
  start: number;
  end: number;
}>;

export type SourceFailure = Readonly<{
  ok: false;
  reason: 'stale' | 'unmapped' | 'ambiguous' | 'mismatch' | 'invalid';
}>;

export type SourceEdit = SourceFailure | Readonly<{
  ok: true;
  snapshot: SourceSnapshot;
  undo(current: SourceSnapshot): SourceFailure | { ok: true; snapshot: SourceSnapshot };
}>;

export interface SourceSnapshot {
  readonly source: string;
  readonly version: string;
  readonly tree: FormulaNode | null;
  readonly warnings: readonly string[];
  rangeOf(node: FormulaNode, unit: SourceUnit): SourceRange | null;
  exponentRangeOf(node: FormulaNode, unit: SourceUnit): SourceRange | null;
  replaceExponent(range: SourceRange, expected: string, digits: string): SourceEdit;
}

// Парсер сообщает позиции в UTF-16 до пересчёта в единицы получателя.
export interface SourceTrace {
  node(node: FormulaNode, start: number, end: number): void;
  exponent(node: FormulaNode, start: number, end: number, grouped: boolean): void;
}
