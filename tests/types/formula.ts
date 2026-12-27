import type { EmptyRow } from '../../src/contracts/tree.js';
import type {
  CopyMessage, FormulaFormat, InputFormat, FormulaMessage, Outcome, Prepared, ResultKind, WordReadback,
} from '../../src/contracts/formula.js';
import { copyOutcome, fileOutcome, wordOutcome, wordReadback } from '../../src/core/result.js';
import { readFormulaMessage } from '../../src/core/records.js';

const input: InputFormat = 'mathlive';
const hole: EmptyRow = { type: 'row', children: [] };
const message: FormulaMessage = {
  version: 1, source: 'x/2', format: 'ascii',
  warnings: [{ code: 'appearance', message: 'Сверьте начертание.' }],
};
const format: FormulaFormat = readFormulaMessage(message).format;
const copy: CopyMessage = { version: 1, target: 'ascii', format: 'ascii', text: 'x/2', warnings: [] };
// @ts-expect-error Обработчик не может выдать ASCII за OMML.
const wrongFormat: CopyMessage = { ...copy, target: 'omml' };
const outputs: Prepared[] = [copyOutcome('docs'), fileOutcome(format), wordOutcome];
const result: Outcome = wordReadback('exact');
const unchecked: null = result.receiver.edit;

// @ts-expect-error Внутренний диалект поля не выбирают для сохранения.
fileOutcome(input);
// @ts-expect-error Изображение не служит целью копирования.
copyOutcome('image');
// @ts-expect-error Распознанный формат не может оставаться автоматическим.
const auto: FormulaFormat = 'auto';
// @ts-expect-error В сообщении v1 нет неструктурированных предупреждений.
const old: FormulaMessage = { ...message, warnings: ['Сверьте начертание.'] };
// @ts-expect-error Нет неизвестной причины потерь.
const unknown: FormulaMessage = { ...message, warnings: [{ code: 'future', message: 'x' }] };
// @ts-expect-error Вид результата определяет ожидаемый способ правки.
const image: ResultKind = { kind: 'image', edit: 'in-place' };
// @ts-expect-error Шаблон не выдаётся как родная формула Word.
const target: Prepared = { ...wordOutcome, format: 'json' };
// @ts-expect-error Подготовка ещё не подтверждает чтение в Word.
const written: WordReadback = wordOutcome;
// @ts-expect-error Чтение не доказывает правку после повторного открытия.
const edited: WordReadback = { ...result, receiver: { ...result.receiver, edit: 'in-place' } };
