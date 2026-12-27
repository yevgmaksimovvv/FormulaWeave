import type { Readers, Writers, OutputFormat } from '../../src/contracts/conversion.js';
import type { FormulaNode } from '../../src/contracts/tree.js';
import { parseFormula, serializeFormula, convertFormula, mathLiveDraftSource } from '../../src/core/index.js';
import { inspectTree } from '../../src/core/inspection.js';
import { readInput, reviewInput } from '../../src/core/model.js';
import { readXML } from '../../src/core/xml.js';

const parsed = parseFormula('a/b');
const format: OutputFormat = parsed.format;
const tree: FormulaNode = parsed.tree;
const output: string = serializeFormula(tree, 'mathml').text;
const text: string = mathLiveDraftSource(output, tree);
const warnings = convertFormula(text, null, format).warnings;
const input = readInput(text, format, tree);
if (input) {
  const valid: boolean = reviewInput(input, inspectTree(input.tree, input.supplied), warnings).ready;
}

type Input = Readers<ReturnType<typeof readXML>>;
declare const readers: Input;
declare const writers: Writers;
const { omml, ...withoutOmml } = readers;
const { ascii, ...withoutAscii } = writers;
// @ts-expect-error Пропущен разбор OMML.
const missingReader: Input = withoutOmml;
// @ts-expect-error Пропущена запись ASCII.
const missingWriter: Writers = withoutAscii;
// @ts-expect-error Для разбора XML нужен уже проверенный корень, а не строка.
const wrongReader: Input = { ...readers, mathml: readers.latex };
// @ts-expect-error Сериализатор должен вернуть строку.
const wrongWriter: Writers = { ...writers, latex: () => tree };
// @ts-expect-error На входе разбора должна быть строка.
parseFormula(tree);
// @ts-expect-error Неизвестный формат.
parseFormula('x', 'html');
// @ts-expect-error Не определено направление вывода.
serializeFormula(tree, 'auto');
// @ts-expect-error Выбор результата обязателен.
convertFormula('a/b', 'ascii');
// @ts-expect-error У дроби нет знаменателя.
serializeFormula({ type: 'fraction', bar: 'bar', numerator: tree }, format);
// @ts-expect-error Выбор входного формата не может остаться автоматическим.
const unknown: typeof parsed.format = 'auto';
// @ts-expect-error Предупреждения содержат текст.
warnings.push(42);
