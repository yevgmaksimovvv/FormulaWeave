import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { panel } from '../../integrations/docs/build.mjs';

const bundle = panel();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('base64url');

function open(initial = {}) {
  const state = { file: 'private-file', tab: 'private-tab', row: 0, reads: 0, type: 'TEXT', ...initial };
  const body = {
    getType: () => state.parent ?? 'BODY_SECTION',
    getChildIndex(node) { assert.equal(node, paragraph); return state.row; },
  };
  const paragraph = { getType: () => 'PARAGRAPH', getParent: () => body };
  const text = { getType: () => state.type, getParent: () => paragraph };
  const doc = {
    getId: () => state.file,
    getActiveTab: () => ({ getId: () => state.tab }),
    getCursor() {
      state.reads++;
      if (state.denied) throw Error('private-error');
      if (state.switchTab) state.tab = 'other';
      return state.missing ? null : { getElement: () => state.type === 'PARAGRAPH' ? paragraph : text };
    },
  };
  let shown;
  const menu = [];
  const ui = {
    createMenu(name) { menu.push(name); return this; },
    addItem(label, fn) { menu.push(label, fn); return this; },
    addToUi() { menu.push('added'); },
    showSidebar(output) { shown = output; },
  };
  const windowId = randomUUID();
  const server = runInNewContext(bundle['Code.gs'] + '\n({ onOpen, showPanel_, checkContext })', {
    Utilities: { getUuid: () => windowId, DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (algo, input, charset) => createHash(algo).update(input, charset).digest(),
      base64EncodeWebSafe: bytes => bytes.toString('base64url') },
    DocumentApp: { getActiveDocument: () => doc, getUi: () => ui,
      ElementType: { TEXT: 'TEXT', PARAGRAPH: 'PARAGRAPH', BODY_SECTION: 'BODY_SECTION' } },
    HtmlService: {
      createHtmlOutputFromFile: name => ({ getContent: () => bundle[name + '.html'] }),
      createTemplateFromFile(name) {
        assert.equal(name, 'Panel');
        return { evaluate() { return this; }, setTitle() { return this; } };
      },
    },
  });
  server.onOpen();
  assert.deepEqual(menu, ['FormulaWeave', 'Открыть панель', 'showPanel_', 'added']);
  assert.equal(state.reads, 0);
  server.showPanel_();
  const documentId = digest([windowId, state.file, state.tab]);
  const target = digest([documentId, state.row]);
  assert.equal(shown.client, bundle['Client.html']);
  assert.deepEqual([shown.windowId, shown.documentId, shown.target], [windowId, documentId, target]);
  const request = { version: 1, id: 1, windowId, documentId, target };
  return { state, request, check: patch => server.checkContext({ ...request, ...patch }) };
}

test('Меню открывает панель для текста и пустого абзаца без чтения содержимого', () => {
  for (const type of ['TEXT', 'PARAGRAPH']) {
    const { request, check } = open({ type });
    assert.deepEqual(structuredClone(check()), { ...request, ok: true });
  }
});

test('Смена документа или вкладки останавливает проверку до чтения курсора', () => {
  for (const change of [{ file: 'copy' }, { tab: 'other' }]) {
    const { state, check } = open();
    const before = state.reads;
    Object.assign(state, change);
    assert.throws(() => check());
    assert.equal(state.reads, before);
  }
});

test('Потеря доступа, смена вкладки при чтении и другая цель блокируют подтверждение', () => {
  for (const change of [{ denied: true }, { switchTab: true }, { missing: true }, { row: 1 },
    { type: 'EQUATION' }, { parent: 'TABLE_CELL' }]) {
    const { state, check } = open();
    Object.assign(state, change);
    assert.throws(() => check());
  }
});

test('Сервер отклоняет неверный номер, версию и подмену контекста', () => {
  const { check } = open();
  for (const patch of [{ id: 0 }, { id: -1 }, { id: 1.5 }, { id: '1' }, { version: 2 },
    { windowId: randomUUID() }, { documentId: digest('other') }, { target: digest('other') }, { source:'extra' }]) {
    assert.throws(() => check(patch));
  }
});
