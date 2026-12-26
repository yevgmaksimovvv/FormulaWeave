import test from 'node:test';
import assert from 'node:assert/strict';
import { DOCS_MIME, installClipboard } from '../../src/clipboard/index.js';
import { createSession } from '../../src/ui/session.js';
import { attachTransfer } from '../../src/ui/transfer.js';
import { parseFormula } from '../../src/core/index.js';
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

function mount(t, clipboard = {}) {
  const controls = { target: {}, copy: {} };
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
    lastOffset: 6, selectionIsCollapsed: true, selection: { ranges: [[0, 0]] },
  });
  const dialogs = [], log = [];
  const transfer = attachTransfer({
    field, session, refresh() {}, syncVisual() {},
    load: item => session.load(item), insert: () => assert.fail('Unexpected partial insertion'),
    notify: (message, kind) => log.push({ message, kind }),
    dialogs: { copyDialog: data => dialogs.push(data) },
  });
  installClipboard(transfer);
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
  assert.deepEqual([...dispatch(field, 'copy').values], [['text/plain', '\\(' + expected + '\\)']]);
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
  const xml = dispatch(field, 'copy').values.get('text/plain');
  assert.match(xml, /^<math [^>]*display="inline">/);
  assert.deepEqual(parseFormula(xml, 'mathml').tree, session.current.draft.tree);

  transfer.setTarget('docs');
  session.setDraft('\\binom{p}{r}', 'latex');
  assert.equal(dispatch(field, 'copy').values.size, 0);
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].warnings.join(' '), /биномиальный/);
  assert.ok(session.undo());
  assert.equal(session.current.draft.source, expected);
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
  await Promise.resolve();
  assert.equal(log.at(-1).message, '');
  assert.equal(dialogs.length, 1);
  requests[0].resolve();
  await Promise.resolve();
  assert.equal(log.at(-1).message, '');
  transfer.copy();
  dispatch(field, 'copy');
  requests[2].reject(Error('blocked'));
  await Promise.resolve();
  assert.equal(dialogs.length, 1);
  assert.equal(log.at(-1).kind, 'success');
  transfer.copy();
  session.setDraft('u+9', 'latex');
  requests[3].resolve();
  await Promise.resolve();
  assert.equal(log.at(-1).message, '');
});

test('Границы аргументов можно проверить без второго действия, оформление требует прежнего подтверждения', t => {
  const { field, session, transfer, dialogs, log } = mount(t);
  transfer.setTarget('docs');
  for (const source of ['\\sum_{k=2}^m k^3', '\\log_4 p', '\\int_2^5 r\\,dr', '\\sin x']) {
    session.setDraft(source, 'latex');
    const revision = session.revision;
    assert.match(transfer.forCopy(false).advisory, /Сверьте границы/);
    const copy = dispatch(field, 'copy');
    assert.deepEqual(parseFormula(copy.values.get('text/plain'), 'latex').tree, session.current.draft.tree);
    assert.equal(dialogs.length, 0);
    assert.match(log.at(-1).message, /сверьте границы/);
    assert.equal(session.revision, revision);
  }
  session.setDraft('\\mathbf{\\sin u}', 'latex');
  assert.equal(dispatch(field, 'copy').values.size, 0);
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].warnings.join(' '), /жирное/);
  assert.match(dialogs[0].warnings.join(' '), /аргумента функции/);
  for (const payload of [sum, sine]) {
    session.clear();
    const { reads } = dispatch(field, 'paste', { [DOCS_MIME]: payload, 'text/plain': 'unrelated' });
    assert.deepEqual(reads, [DOCS_MIME]);
    assert.ok(session.current.draft.ready);
    assert.match(session.current.draft.warnings.join(' '), /Сверьте границы/);
    assert.equal(dialogs.length, 1);
  }
});
