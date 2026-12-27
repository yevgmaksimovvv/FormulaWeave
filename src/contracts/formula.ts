import type { FormulaNode } from './tree.js';
import type { formats, faces, risks } from './input.js';

export type FormulaFormat = typeof formats[number];
export type InputFormat = FormulaFormat | 'auto' | 'mathlive';
export type CopyTarget = 'word' | 'docs' | FormulaFormat;
export type LossRisk = typeof risks[number];
export type FormulaWarning = Readonly<{ code: LossRisk | 'conversion' | 'import'; message: string }>;

export interface FormulaSource {
  source: string;
  format: FormulaFormat;
}

// В сообщении v1 единственный источник дерева — сама запись.
export interface FormulaMessage extends FormulaSource {
  version: 1;
  warnings: readonly FormulaWarning[];
}

type CopyDestination =
  | { target: 'word'; format: 'mathml' }
  | { target: 'docs'; format: 'latex' }
  | { [F in FormulaFormat]: { target: F; format: F } }[FormulaFormat];

export type CopyMessage = CopyDestination & Pick<FormulaMessage, 'version' | 'warnings'> & {
  text: string;
  hint?: string;
};

// Старый обработчик вправе передать дерево с отдельной текстовой подписью.
export interface LegacyFormula extends FormulaSource {
  tree?: FormulaNode;
  warnings: string[];
}

export interface Template extends FormulaSource {
  variant: typeof faces[number] | null;
  color: string | null;
  review?: true;
}

type Equation = { kind: 'native-equation'; edit: 'in-place' };
type SourceObject = { kind: 'source-object'; edit: 'reopen-source' };
type Text = { kind: 'text'; edit: 'edit-text' };
type Image = { kind: 'image'; edit: 'replace-image' };
export type ResultKind = Readonly<Equation | SourceObject | Text | Image>;

export type Destination =
  | { route: 'word-copy' | 'math-import'; format: 'mathml'; expected: Equation }
  | { route: 'docs-copy'; format: 'latex'; expected: Equation }
  | { route: 'word-insert'; format: 'omml'; expected: Equation }
  | { route: 'word-docx' | 'writer-docx'; format: 'docx'; expected: Equation }
  | { route: 'text-copy' | 'source-file'; format: FormulaFormat; expected: Text }
  | { route: 'library-template'; format: 'json'; expected: SourceObject }
  | { route: 'image-only'; format: 'image'; expected: Image };

export type Prepared = Readonly<Destination & { risks: readonly LossRisk[]; receiver: null }>;
export type WordReadback = Readonly<Extract<Destination, { route: 'word-insert' }> & {
  risks: readonly LossRisk[];
  receiver: Readonly<{ kind: 'native-equation'; check: 'readback'; edit: null }>;
}>;

export type Outcome = Prepared | WordReadback;
