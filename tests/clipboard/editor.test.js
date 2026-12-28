import test from 'node:test';
import assert from 'node:assert/strict';
import { DOCS_MIME, installClipboard } from '../../src/clipboard/index.js';
import { createSession } from '../../src/ui/session.js';
import { attachTransfer } from '../../src/ui/transfer.js';
import { parseFormula } from '../../src/core/index.js';
import { installWord } from '../../src/word/index.js';
import { exportDraft } from '../../src/ui/model.js';
import { Channel } from '../word/channel.js';
import { fraction, sine, sum } from './samples.js';

// Те же обработчики поля и модель редактора, без браузера и системного буфера.
function dispatch(field, name, input = {}) {
  const values = new Map(Object.entries(input));
  const reads = [];
  const event = new Event(name, { cancelable: true });
  event.clipboardData = {
    get types() { return [...values.keys()]; },
    getData(type) { reads.push(type); return values.get(type) ?? ''; },
    clearData() { values.clear(); },
    setData(type, data) { values.set(type, data); },
  };
  assert.equal(field.dispatchEvent(event), false);
  return { values, reads };
}

function explicit(transfer) {
  const values = new Map();
  const event = new Event('copy', { cancelable:true });
  event.clipboardData = {
    get types() { return [...values.keys()]; },
    setData(type, data) { values.set(type, data); },
  };
  transfer.copy(event, true);
  assert.ok(event.defaultPrevented);
  return { values };
}

function mount(t, clipboard = {}, options = {}) {
  const controls = { target: {}, copy: {}, copyAs: {} };
  for (const [key, value] of Object.entries({
    document: { getElementById: name => controls[name] },
    navigator: { clipboard },
    localStorage: { getItem: () => null, setItem() {} },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const session = createSession();
  const field = Object.assign(new EventTarget(), {
    selection: { ranges: [[0, 0]] },
    selectionKind() { return this.selection.ranges[0][1] === 6 ? 'all' : 'caret'; },
  });
  field.transferNodes = [field];
  const dialogs = [], log = [];
  const transfer = attachTransfer({
    field, session, ...options, refresh() {}, checkpoint:session.checkpoint,
    load: item => session.load(item), insert: () => assert.fail('Unexpected partial insertion'),
    notify: (message, kind) => log.push({ message, kind }),
    dialogs: { copyDialog: data => dialogs.push(data) },
  });
  if (!options.installClipboard) installClipboard(transfer);
  return { field, session, transfer, dialogs, log };
}

test('Вставка объекта в редактор, выбор назначения, отказ при ошибке и подтверждение потерь', t => {
  const { field, session, transfer, dialogs, log } = mount(t);
  const input = { [DOCS_MIME]: fraction, 'text/plain': 'm4', 'text/html': '<img>' };
  const expected = '\\frac{m}{4}';
  assert.deepEqual(dispatch(field, 'paste', input).reads, [DOCS_MIME]);
  assert.equal(session.current.draft.source, expected);
  assert.equal(session.current.draft.tree.type, 'fraction');
  assert.equal(session.current.draft.ready, true);
  assert.deepEqual(session.current.draft.warnings, []);
  transfer.setTarget('docs');
  const both = dispatch(field, 'copy').values;
  assert.equal(both.get('text/plain'), '\\(' + expected + '\\)');
  assert.deepEqual(parseFormula(both.get('text/html'),'mathml').tree,session.current.draft.tree);
  assert.deepEqual([...explicit(transfer).values], [['text/plain', '\\(' + expected + '\\)']]);
  assert.equal(log.at(-1).kind, 'success');
  assert.equal(dialogs.length, 0);

  const revision = session.revision;
  dispatch(field, 'paste', input);
  assert.equal(session.revision, revision);
  assert.match(log.at(-1).message, /выделите всю/);
  field.selection = { ranges: [[0, 6]] };
  assert.deepEqual(dispatch(field, 'paste', { ...input, [DOCS_MIME]: 'invalid' }).reads, [DOCS_MIME]);
  assert.equal(log.at(-1).kind, 'error');
  assert.equal(session.revision, revision);
  transfer.setTarget('word');
  assert.deepEqual(dispatch(field, 'copy').values,both);
  const xml = explicit(transfer).values.get('text/plain');
  assert.match(xml, /^<math [^>]*display="inline">/);
  assert.deepEqual(parseFormula(xml, 'mathml').tree, session.current.draft.tree);

  transfer.setTarget('docs');
  session.setDraft('\\binom{p}{r}', 'latex');
  assert.equal(explicit(transfer).values.size, 0);
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].warnings.join(' '), /биномиальный/);
  assert.ok(session.undo());
  assert.equal(session.current.draft.source, expected);
});

test('Одна картинка без исходника не заменяет редактируемый черновик', t => {
  const { field, session, log } = mount(t);
  for (const source of ['\\frac{x}{2}', '\\begin{matrix}1&\\\\3&4\\end{matrix}', '\\sum_{k=1}^{8}k']) {
    session.setDraft(source, 'latex');
    const revision = session.revision;
    field.selection = { ranges: [[0, 6]] };
    const { reads } = dispatch(field, 'paste', { 'image/png': 'synthetic', Files: '' });
    assert.deepEqual(reads, ['text/plain']);
    assert.equal(session.revision, revision);
    assert.equal(session.current.draft.source, source);
    assert.equal(log.at(-1).kind, 'error');
    assert.match(log.at(-1).message, /Изображения/);
  }
});

test('Параметр конструктора не регистрирует привилегированный обработчик', t => {
  const { field, session, log, transfer } = mount(t, {}, {
    installClipboard: ({ setCopyProvider }) => setCopyProvider((tree, target) =>
      ({ target, text: 'x', warnings: [], hint: 'Уравнение вставлено в документ.' })),
  });
  session.setDraft('\\frac{a}{2}', 'latex');
  transfer.setTarget('latex');
  assert.equal(explicit(transfer).values.get('text/plain'), '\\frac{a}{2}');
  assert.doesNotMatch(log.at(-1).message, /вставлено/);
});

test('installClipboard(editor) сохраняет подсказки для суммы и предупреждения конвертера', t => {
  const { session, transfer } = mount(t);
  transfer.setTarget('docs');
  session.setDraft('\\sum_{k=1}^{8}k', 'latex');
  const sum = transfer.forCopy(false,true);
  assert.match(sum.hint, /сверьте границы слагаемого/);
  assert.match(sum.details.join(' '), /слагаемого под знаком суммы/);
  session.setDraft('\\mathbf{q}', 'latex');
  assert.match(transfer.forCopy(false,true).warnings.join(' '), /жирное начертание/);
  transfer.setTarget('word');
  assert.match(transfer.forCopy(false,true).warnings.join(' '), /жирный курсив/);
  transfer.setTarget('ascii');
  session.setDraft('\\textcolor[HTML]{A32754}{q}', 'latex');
  assert.match(transfer.forCopy(false,true).warnings.join(' '), /не сохраняет цвет/);
});

test('Обработчик копирования не может подтвердить вставку в документ', t => {
  const { field, session, transfer, dialogs, log } = mount(t);
  session.setDraft('\\frac{a}{2}', 'latex');
  for (const target of ['word', 'docs', 'latex']) {
    transfer.setTarget(target);
    transfer.setCopyProvider(() => ({
      target, text: 'a', warnings: [], hint: 'Уравнение вставлено в документ.',
      outcome: { receiver: { kind: 'native-equation', check: 'readback' } }, verified: true,
    }));
    const prepared = transfer.forCopy(false,true);
    assert.equal(prepared.outcome.receiver, null);
    assert.equal(prepared.verified, undefined);
    explicit(transfer);
    assert.match(log.at(-1).message, target === 'latex' ? /Текст скопирован/ : /Формула скопирована для/);
    assert.doesNotMatch(log.at(-1).message, /вставлено|вставлена|выполнена/);
    const claim = 'Уравнение вставлено в документ.';
    transfer.setCopyProvider(() => ({ target, text: 'a', warnings: [claim], advisory: claim, hint: claim }));
    assert.equal(explicit(transfer).values.size, 0);
    assert.equal(dialogs.at(-1).warnings.length, 1);
    assert.doesNotMatch(JSON.stringify(dialogs.at(-1)), /вставлено/);
    transfer.setCopyProvider(() => { throw Error(claim); });
    assert.equal(explicit(transfer).values.size, 0);
    assert.equal(log.at(-1).kind, 'error');
    assert.doesNotMatch(log.at(-1).message, /вставлено/);
    transfer.setCopyProvider(() => ({ target, text: 'a', format: 'image', warnings: [] }));
    assert.equal(explicit(transfer).values.size, 0);
    assert.equal(log.at(-1).kind, 'error');
  }
});

test('Поздний ответ не показывает прежний успех поверх нового отказа и не открывает устаревший диалог', async t => {
  const requests = [];
  const { field, session, transfer, dialogs, log } = mount(t, {
    writeText: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
  });
  session.setDraft('u+8', 'latex');
  dispatch(field, 'copy');
  assert.equal(log.at(-1).kind, 'success');
  transfer.copy();
  transfer.copy();
  requests[1].reject(Error('blocked'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(log.at(-1).message, '');
  assert.equal(dialogs.length, 1);
  requests[0].resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(log.at(-1).message, '');
  transfer.copy();
  dispatch(field, 'copy');
  requests[2].reject(Error('blocked'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dialogs.length, 1);
  assert.equal(log.at(-1).kind, 'success');
  transfer.copy();
  session.setDraft('u+9', 'latex');
  requests[3].resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(log.at(-1).message, '');
});

test('Границы аргументов можно проверить без второго действия, оформление требует прежнего подтверждения', t => {
  const { field, session, transfer, dialogs, log } = mount(t);
  transfer.setTarget('docs');
  for (const source of ['\\sum_{k=2}^m k^3', '\\log_4 p', '\\int_2^5 r\\,dr', '\\sin x']) {
    session.setDraft(source, 'latex');
    const revision = session.revision;
    assert.match(transfer.forCopy(false,true).advisory, /Сверьте границы/);
    const copy = explicit(transfer);
    assert.deepEqual(parseFormula(copy.values.get('text/plain'), 'latex').tree, session.current.draft.tree);
    assert.equal(dialogs.length, 0);
    assert.match(log.at(-1).message, /сверьте границы/);
    assert.equal(session.revision, revision);
  }
  session.setDraft('\\mathbf{\\sin u}', 'latex');
  assert.equal(explicit(transfer).values.size, 0);
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].warnings.join(' '), /жирное/);
  assert.match(dialogs[0].warnings.join(' '), /аргумента функции/);
  for (const payload of [sum, sine]) {
    session.clear();
    const { reads } = dispatch(field, 'paste', { [DOCS_MIME]: payload, 'text/plain': 'unrelated' });
    assert.deepEqual(reads, [DOCS_MIME]);
    assert.ok(session.current.draft.ready);
    const { warnings, advisory } = session.current.draft;
    assert.match(warnings.join(' '), /структура/);
    assert.match([...warnings, advisory].join(' '), /Сверьте границы/);
    assert.equal(dialogs.length, 1);
  }
});

test('Отдельная подсказка о границах не требует второго нажатия после импорта из Docs', async t => {
  const { field, session, transfer, dialogs } = mount(t);
  for (const [command, sample, hint] of [
    ['\\sin', '\x1a\x1f-a\x1e', /аргумента функции/],
    ['\\intab', '\x1a\x19\x1d\x1b-bdb\x1e', /подынтегрального/],
    ['\\sumab', '\x1a\x19\x1d\x1b-c\x1e', /суммы/],
  ]) {
    session.clear();
    const payload = JSON.stringify({ data: JSON.stringify({ resolved: {
      dsl_spacers: sample, dsl_styleslices: [
        { stsl_type: 'equation_function', stsl_styles: [null, { eqfs_c: command }] },
      ],
    } }) });
    dispatch(field, 'paste', { [DOCS_MIME]: payload });
    const draft = session.current.draft;
    assert.match(draft.advisory, hint);
    assert.deepEqual(draft.warnings, []);
    const tree = structuredClone(draft.tree);
    for (const target of ['word', 'docs', 'omml', 'latex']) {
      transfer.setTarget(target);
      const expected = transfer.forCopy(false,true);
      assert.deepEqual(expected.warnings, []);
      assert.equal(explicit(transfer).values.get('text/plain'), expected.text);
      assert.equal(dialogs.length, 0);
    }
    assert.deepEqual(session.current.draft.tree, tree);
    const webview = new Channel(), buttons = {};
    const controller = installWord({
      bindDraftContext:session.bindDraftContext,
      getDraft:() => ({ ...draft, revision:session.revision, warnings:[...draft.warnings,...draft.previewWarnings] }),
      exportFormula:format => exportDraft(draft, format),
      onChange:() => () => {}, getPanel:() => 'editor', notify() {},
      addAction(options) { return buttons[options.id] = { ...options, remove() {} }; },
    }, { webview, timeoutMs:1000 });
    try {
      webview.select('caret');
      await controller.ready;
      const pending = buttons['word-insert'].onClick();
      assert.deepEqual(webview.sent.map(x => x.action), ['selection', 'insert']);
      const omml = webview.sent.at(-1).omml;
      assert.deepEqual(parseFormula(omml, 'omml').tree, tree);
      webview.select('equation', { omml });
      await pending;
    } finally { controller.dispose(); }
  }
});

test('Смена назначения отменяет прежний ответ, а отказ для текущей цели сохраняет подсказку', async t => {
  const calls = [];
  const { session, transfer, dialogs, log } = mount(t, {
    writeText: () => new Promise((resolve, reject) => calls.push({ resolve, reject })),
  });
  session.setDraft('\\sum_{j=2}^p z', 'latex');
  for (const method of ['resolve', 'reject']) {
    transfer.setTarget('docs');
    transfer.copy();
    transfer.setTarget('word');
    transfer.setTarget('docs');
    calls.at(-1)[method]();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(log.at(-1).message, '');
    assert.equal(dialogs.length, 0);
  }
  transfer.copy();
  calls.at(-1).reject();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].warnings.join(' '), /слагаемого под знаком суммы/);
  assert.equal(dialogs[0].text, transfer.forCopy(false).text);
});

test('Внешний обработчик не может подтвердить вставку через предупреждение или подменить версию', t => {
  const { field, session, transfer, dialogs, log } = mount(t);
  const claim = 'Уравнение вставлено в Word.';
  const source = { version: 1, source: 'x/2', format: 'ascii', warnings: [{ code: 'import', message: claim }] };
  transfer.setPasteReader(() => source);
  dispatch(field, 'paste');
  const draft = session.current.draft;
  assert.equal(draft.tree.type, 'fraction');
  assert.match(draft.warnings.join(' '), /Сверьте/);
  assert.doesNotMatch(JSON.stringify(draft), /вставлено/);
  field.selection = { ranges: [[0, 6]] };
  for (const data of [
    { ...source, version: 2 }, { ...source, source: 'x/' },
    { ...source, warnings: [{ code: 'future', message: claim }] },
    { ...source, tree: draft.tree }, { source: 'x', format: 'unknown', tree: draft.tree, warnings: [] },
  ]) {
    transfer.setPasteReader(() => data);
    dispatch(field, 'paste', { 'text/plain': 'y' });
    assert.equal(log.at(-1).kind, 'error');
    assert.equal(session.current.draft, draft);
  }
  transfer.setPasteReader(() => ({ source: 'подпись', format: 'latex', warnings: [claim], tree: draft.tree }));
  dispatch(field, 'paste');
  assert.equal(session.current.draft.source, 'подпись');
  transfer.setTarget('original');
  assert.equal(explicit(transfer).values.size, 0);
  assert.match(dialogs.pop().warnings[0], /не воспроизводит/);
  transfer.setTarget('word');
  assert.doesNotMatch(JSON.stringify(session.current.draft), /вставлено/);
  transfer.setCopyProvider((_, target) => ({ version: 2, target, text: 'a', warnings: [] }));
  assert.equal(dispatch(field, 'copy').values.size, 0);
  assert.equal(log.at(-1).kind, 'error');
  assert.equal(dialogs.length, 0);
});

test('Исходник сохраняет пробелы до оформления и смены отображения', t => {
  const { session, transfer, dialogs } = mount(t);
  const input = '  x+2  ';
  session.setDraft(input, 'latex');
  session.setAppearance({ variant:'bold', color:'#2855A5' });
  assert.equal(session.current.draft.format, 'omml');
  session.selectFormat('mathml');
  transfer.setTarget('original');
  assert.deepEqual([...explicit(transfer).values], [['text/plain',input]]);
  session.edit('y+3', false, 'latex', '', true);
  assert.equal(explicit(transfer).values.get('text/plain'),'y+3');
  assert.equal(dialogs.length,0);
});
