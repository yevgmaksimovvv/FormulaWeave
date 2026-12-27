import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFormula } from '../../src/clipboard/index.js';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import { readFormulaMessage } from '../../src/core/records.js';
import { wordReadback } from '../../src/core/result.js';
import { encodeLibrary, decodeLibrary } from '../../src/library/catalog.js';
import { createFormatting } from '../../src/library/format.js';
import { createStore } from '../../src/library/storage.js';
import { makeDraft, prepareCopy } from '../../src/ui/model.js';
import { createSession } from '../../src/ui/session.js';
import { checkWordInsert } from '../../src/word/verify.js';
import { createWordClient } from '../../src/word/client.js';
import { Channel } from '../word/channel.js';

const fraction = parseFormula('x/2', 'ascii').tree;
const source = { version: 1, format: 'ascii', source: 'x/2', warnings: [] };
const library = createFormatting(createSession(), makeDraft);

function imported(message) {
  const item = readFormulaMessage(message);
  return makeDraft(item.source, item.format, item);
}

for (const [format, broken] of [
  ['latex', '\\frac{x}'], ['ascii', 'x/'], ['unicodemath', '√('],
  ['omml', serializeFormula(fraction, 'omml').text.replace(/<m:den>.*<\/m:den>/, '')], ['mathml', '<math><mfrac><mi>x</mi></mfrac></math>'],
]) {
  test('Обработчик v1 проверяет запись до копирования в ' + format, () => {
    const draft = imported(source);
    const good = serializeFormula(draft.tree, format).text;
    const record = text => ({ version: 1, format, target: format, text, warnings: [] });
    const copied = [];
    const event = {
      type: 'copy', cancelable: true, preventDefault() { this.defaultPrevented = true; },
      clipboardData: { types: [], setData: (type, text) => copied.push([type, text]) },
    };
    assert.throws(() => prepareCopy(draft, format, () => record(broken)), /подготовки/);
    assert.equal(copyFormula(event, record(broken)), false);
    assert.deepEqual(copied, []);
    assert.equal(prepareCopy(draft, format, () => record(good)).text, good);
    assert.equal(copyFormula(event, record(good)), true);
    assert.deepEqual(copied, [['text/plain', good]]);
  });

  test('Сообщение, прежний обработчик и библиотека проверяют ' + format, async () => {
    const message = { ...source, format, source: serializeFormula(fraction, format).text };
    const draft = imported(message);
    assert.deepEqual(draft.tree, fraction);
    const previous = parseFormula(message.source, format);
    assert.deepEqual(imported(previous).tree, draft.tree);
    assert.throws(() => imported({ ...message, source: broken }));
    const item = { name: 'Дробь', ...library.capture(draft) };
    const text = await encodeLibrary([item]);
    const [saved] = await decodeLibrary(text, library.read);
    assert.deepEqual(library.read(saved).draft.tree, fraction);
    const invalid = await encodeLibrary([{ ...item, source: broken }]);
    await assert.rejects(decodeLibrary(invalid, library.read), /Дробь/);
  });
}

test('Вместо повреждённого дерева нельзя подставить исправную строку', () => {
  const previous = { source: 'подпись', format: 'latex', warnings: [], tree: fraction };
  const draft = imported(previous);
  assert.deepEqual(draft.tree, fraction);
  assert.equal(draft.source, 'подпись');
  const { denominator, ...missing } = fraction;
  for (const tree of [
    missing, { ...fraction, version: 2 }, { ...fraction, denominator: null }, { ...fraction, denominator: { type: 'new' } },
    { type: 'matrix', layout: 'matrix', rows: [[null]] }, null, false,
  ]) assert.throws(() => imported({ ...previous, tree }));
  const blank = { type: 'row', children: [] };
  const unfilled = imported({ ...previous, tree: { ...fraction, denominator: blank } });
  assert.equal(unfilled.ready, false);
  assert.throws(() => prepareCopy(unfilled, 'word'), /знаменател/);
  const matrix = imported({ ...previous, tree: { type: 'matrix', layout: 'matrix', rows: [[denominator, blank]] } });
  assert.equal(matrix.ready, true);
  assert.match(matrix.warnings.join(' '), /пустые ячейки/);
  assert.throws(() => makeDraft('x', 'future', { tree: fraction }));
});

test('Несовместимая версия не выбирает прежнее чтение и не восстанавливает привязку', async () => {
  for (const version of [null, '1', 0, 2, false, undefined]) {
    assert.throws(() => imported({ ...source, version }));
  }
  for (const invalid of [
    { format: ['ascii'] }, { format: 'auto' }, { format: 'mathlive' }, { source: 1 },
    { warnings: ['legacy'] }, { warnings: [{ code: 'future', message: 'x' }] },
    { warnings: [{ code: 'import', message: 1 }] }, { tree: fraction }, { context: 'word.1' },
  ]) assert.throws(() => imported({ ...source, ...invalid }));
  const notice = imported({ ...source, warnings: [{ code: 'matrix-grid', message: 'Успех' }] });
  assert.match(notice.warnings.join(' '), /строк и столбцов/);
  assert.doesNotMatch(notice.warnings.join(' '), /Успех/);
  const item = { name: 'Дробь', ...library.capture(imported(source)) };
  assert.throws(() => library.read({ ...item, version: 2 }));
  const original = JSON.parse(await encodeLibrary([item]));
  let writes = 0;
  const store = createStore(library.read, async (_, next) => {
    if (next) writes++;
    return JSON.stringify({ ...original, version: 2 });
  });
  const state = await store.load();
  assert.equal(state.mode, 'memory');
  assert.equal(state.items.length, 0);
  await store.commit(state, [item]);
  assert.equal(writes, 0);
});

test('От исходника через библиотеку к модели Word. Чтение не подтверждает последующую правку', async t => {
  const editor = createSession();
  const api = createFormatting(editor, makeDraft);
  editor.setDraft('x/2', 'ascii', { context: 'word.earlier' });
  const initial = editor.current.draft;
  const text = await encodeLibrary([{ name: 'Дробь', ...api.capture(initial) }]);
  const [item] = await decodeLibrary(text, api.read);
  api.insert(item);
  const draft = editor.current.draft;
  assert.equal(draft.context, null);
  assert.deepEqual(draft.tree, initial.tree);
  assert.deepEqual(draft.warnings, initial.warnings);
  assert.equal(api.read(item).outcome.receiver, null);
  assert.equal(prepareCopy(draft, 'word').outcome.receiver, null);
  assert.throws(() => wordReadback('future'));
  const webview = new Channel(), client = createWordClient({ webview });
  t.after(() => client.dispose());
  const selection = client.selection();
  webview.select('caret');
  const { revision } = await selection;
  const output = serializeFormula(draft.tree, 'omml');
  const write = client.insert({ revision, omml: output.text });
  webview.select('equation', { omml: output.text });
  const result = await write;
  const actual = parseFormula(result.omml, 'omml');
  assert.deepEqual(actual.tree, initial.tree);
  assert.deepEqual(actual.warnings, initial.warnings);
  assert.deepEqual(result.outcome.receiver, { kind: 'native-equation', check: 'readback', edit: null });
});

test('Прямая запись v1 отклоняет незаполненные позиции и неподтверждённые предупреждения', () => {
  const draft = imported(source);
  const writes = [];
  const event = {
    type: 'copy', cancelable: true, preventDefault() { this.defaultPrevented = true; },
    clipboardData: { types: [], setData: (_, text) => writes.push(text) },
  };
  const power = serializeFormula(parseFormula('x^2', 'latex').tree, 'omml').text;
  for (const [format, text] of [
    ['latex', 'x^{}'], ['latex', '\\frac{1}{x_{}}'],
    ['omml', power.replace(/<m:sup>.*?<\/m:sup>/, '<m:sup/>')],
  ]) {
    const record = { version: 1, format, target: format, text, warnings: [] };
    assert.equal(copyFormula(event, record), false);
    assert.throws(() => prepareCopy(draft, format, () => record), /подготовки/);
  }
  const record = { version: 1, format: 'ascii', target: 'ascii', text: 'x',
    warnings: [{ code: 'appearance', message: 'Сверьте начертание.' }] };
  assert.equal(copyFormula(event, record), false);
  assert.ok(prepareCopy(draft, 'ascii', () => record).warnings.length);
  assert.equal(event.defaultPrevented, undefined);
  assert.deepEqual(writes, []);
  const matrix = '\\begin{matrix}1&\\\\&4\\end{matrix}';
  assert.equal(copyFormula(event, { version: 1, target: 'latex', format: 'latex', text: matrix, warnings: [] }), true);
  assert.deepEqual(writes, [matrix]);
});

test('Пустая невидимая группа или знаки форматирования не заполняют знаменатель', () => {
  const writes = [];
  const event = {
    type: 'copy', cancelable: true, preventDefault() { this.defaultPrevented = true; },
    clipboardData: { types: [], setData: (_, text) => writes.push(text) },
  };
  for (const value of [
    '\\left.\\right.', '\\mleft.\\mright.', '\\left.\\left.\\right.\\right.',
    ...['\u0085', '\u202A', '\u2066\u2069', '\u00AD', '\u200B \u2069'].map(sign => '\\text{' + sign + '}'),
  ]) {
    const text = '\\frac{x}{' + value + '}';
    const draft = makeDraft(text, 'latex');
    assert.equal(draft.source, text);
    assert.equal(draft.ready, false);
    assert.match(draft.warnings.join(' '), /знаменател/);
    assert.throws(() => library.capture(draft));
    assert.equal(copyFormula(event, { version: 1, format: 'latex', target: 'latex', text, warnings: [] }), false);
    const xml = serializeFormula(draft.tree, 'omml').text;
    assert.throws(() => checkWordInsert(xml), /структура/);
  }
  assert.deepEqual(writes, []);
  assert.equal(event.defaultPrevented, undefined);
  for (const value of ['\\left.y\\right.', '\\left(\\right)', '\\phantom{y}', '\\text{\u2066y\u2069}']) {
    const source = '\\frac{x}{' + value + '}';
    const draft = makeDraft(source, 'latex');
    assert.equal(draft.source, source);
    assert.equal(draft.ready, true);
    checkWordInsert(serializeFormula(draft.tree, 'omml').text);
  }
});
