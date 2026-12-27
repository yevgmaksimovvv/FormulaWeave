import type { LinearFormat, Readers, Writers } from '../contracts/conversion.js';
import type { FormulaNode, Warn } from '../contracts/tree.js';
import type { SourceTrace } from '../contracts/source.js';
import type { readXML } from './xml.js';

type XmlReaders = Readers<ReturnType<typeof readXML>>;

export function parseLinear(source: string, format: LinearFormat, warn: Warn, emptyRowEnds?: number[], trace?: SourceTrace): FormulaNode;
export function writeLatex(tree: FormulaNode, warn: Warn, mathlive: boolean): string;
export function writeKeyboard(tree: FormulaNode, ascii: boolean, warn: Warn): string;
export const readMathML: XmlReaders['mathml'];
export const readOMML: XmlReaders['omml'];
export const writeMathML: Writers['mathml'];
export const writeOMML: Writers['omml'];
export function sameOMMLRunStyles(source: FormulaNode, restored: FormulaNode, xml: string): boolean;
