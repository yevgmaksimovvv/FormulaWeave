import type { InputFormat } from './formula.js';
import type { FormulaNode, Warn } from './tree.js';

// 'auto' выбирает способ разбора, но не бывает результатом выбора или форматом записи.
export type OutputFormat = Exclude<InputFormat, 'auto'>;
export type XmlFormat = 'mathml' | 'omml';
export type LinearFormat = Exclude<OutputFormat, XmlFormat>;

export type Readers<XmlElement> = {
  [F in OutputFormat]: (input: F extends XmlFormat ? XmlElement : string, warn: Warn) => FormulaNode;
};
export type Writers = {
  [F in OutputFormat]: (tree: FormulaNode, warn: Warn) => string;
};

export interface ParsedFormula {
  source: string;
  format: OutputFormat;
  tree: FormulaNode;
  warnings: string[];
}

export interface SerializedFormula {
  text: string;
  warnings: string[];
}

export type ConvertedFormula = ParsedFormula & SerializedFormula;
