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
  const leaf = value => ({ getType: () => 'TEXT', asText: () => ({ getText: () => value }) });
  const separator = { getType: () => 'SEPARATOR' };
  const equations = [1, 3].map(index => ({
    getType: () => state.selectedType ?? 'EQUATION',
    getParent: () => paragraph,
    asEquation() {
      const args = state.regroup ? [leaf('xy'), separator, leaf('z')] :
        [leaf('x'), separator, leaf('y' + (state.files?.get(state.file)?.[index] ?? state.last ?? 'z'))];
      const fn = { getType: () => 'FUNCTION', asEquationFunction: () => ({
        getCode: () => state.code ?? 'frac', getNumChildren: () => args.length, getChild: i => args[i],
      }) };
      return { getNumChildren: () => 1, getChild: () => fn };
    },
    index,
  }));
  paragraph.getChildIndex = node => node === text ? (state.column ?? 0) : node.index;
  const doc = {
    getSelection() {
      if (state.selected == null) return null;
      const range = { isPartial: () => !!state.partial, getElement: () => equations[state.selected] };
      return { getRangeElements: () => state.mixed ? [range, range] : [range] };
    },
    getId: () => state.file,
    getActiveTab: () => ({ getId: () => state.tab }),
    getCursor() {
      state.reads++;
      if (state.denied) throw Error('private-error');
      if (state.switchTab) state.tab = 'other';
      return state.missing || state.selected != null ? null : { getOffset: () => state.offset ?? 2, getElement: () => state.type === 'PARAGRAPH' ? paragraph : text };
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
  const server = runInNewContext(bundle['Code.gs'] + '\n({ onOpen, showPanel_, checkContext, checkTransfer })', {
    Utilities: { getUuid: () => windowId, DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (algo, input, charset) => createHash(algo).update(input, charset).digest(),
      base64EncodeWebSafe: bytes => bytes.toString('base64url') },
    DocumentApp: {
      getActiveDocument() {
        if (state.appDenied) throw Error('private-access-error');
        return doc;
      },
      getUi: () => ui,
      ElementType: { EQUATION: 'EQUATION', EQUATION_FUNCTION: 'FUNCTION', EQUATION_FUNCTION_ARGUMENT_SEPARATOR: 'SEPARATOR', TEXT: 'TEXT', PARAGRAPH: 'PARAGRAPH', BODY_SECTION: 'BODY_SECTION' } },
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
  return { state, request, transfer: (position, patch) => server.checkTransfer({ ...request, position, ...patch }), check: patch => server.checkContext({ ...request, ...patch }) };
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

test('Сверка места в середине строки учитывает смещение и элемент', () => {
  const { state, transfer } = open();
  const first = transfer(null);
  assert.equal(first.kind, 'cursor');
  assert.match(first.position, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(transfer(first.position, { id: 2 }).position, first.position);
  for (const patch of [{ position: undefined }, { position: '' }, { source: 'extra' }, { id: 0 }]) {
    assert.throws(() => transfer(null, patch));
  }
  for (const change of [{ offset: 3 }, { column: 2 }, { selected: 0 }, { row: 1 },
    { file: 'copy' }, { tab: 'other' }, { denied: true }, { switchTab: true }]) {
    const model = open();
    const saved = model.transfer(null);
    Object.assign(model.state, change);
    assert.throws(() => model.transfer(saved.position));
  }
  state.offset = -1;
  assert.throws(() => transfer(null));
});

test('Две одинаковые дроби различаются по месту, правка в той же позиции по дереву', () => {
  const { state, check, transfer } = open({ selected: 0 });
  assert.equal(check().ok, true);
  const first = transfer(null);
  assert.equal(first.kind, 'equation');
  assert.equal(transfer(first.position, { id: 2 }).position, first.position);
  state.selected = 1;
  assert.equal(check().ok, true);
  assert.throws(() => transfer(first.position));
  const second = transfer(null);
  assert.notEqual(first.position, second.position);
  for (const change of [{ regroup: true }, { last: 'q' }, { code: 'other' }]) {
    const model = open({ selected: 1 });
    const saved = model.transfer(null);
    Object.assign(model.state, change);
    assert.throws(() => model.transfer(saved.position));
  }
});

test('Часть формулы, смешанное выделение и рисунок отклоняются', () => {
  for (const change of [{ partial: true }, { mixed: true }, { selectedType: 'INLINE_IMAGE' }]) {
    assert.throws(() => open({ selected: 0, ...change }));
    const { state, check, transfer } = open({ selected: 0 });
    Object.assign(state, change);
    assert.throws(() => transfer(null));
  }
});

function sharedFiles() {
  const files = new Map([['original', { 1: 'z', 3: 'z' }]]);
  for (const name of ['copy-one', 'copy-two']) files.set(name, { ...files.get('original') });
  files.set('destination', { 1: 'a', 3: 'b' });
  return files;
}

test('Два автора сверяют одну дробь. После правки второго нужна новая проверка цели', () => {
  const files = sharedFiles();
  const first = open({ files, file: 'original', selected: 0 });
  const second = open({ files, file: 'original', selected: 0 });
  const saved = first.transfer(null);
  const own = second.transfer(null);
  assert.notEqual(first.request.windowId, second.request.windowId);
  assert.equal(second.transfer(own.position, { id: 2 }).ok, true);
  files.get(second.state.file)[1] = 'q';
  assert.equal(first.check().ok, true);
  assert.throws(() => first.transfer(saved.position, { id: 2 }), /заново выберите/);
  assert.throws(() => second.transfer(own.position, { id: 3 }), /заново выберите/);
  const fresh = first.transfer(null, { id: 3 });
  assert.notEqual(fresh.position, saved.position);
  assert.equal(first.transfer(fresh.position, { id: 4 }).ok, true);
  assert.deepEqual(files.get('original'), { 1: 'q', 3: 'z' });
  assert.deepEqual(files.get('copy-one'), { 1: 'z', 3: 'z' });
});

test('Копии и другой файл требуют своей сверки даже при одинаковом содержимом', () => {
  const files = sharedFiles();
  for (const selected of [null, 0]) {
    const original = open({ files, file: 'original', selected });
    const saved = original.transfer(null);
    for (const file of ['copy-one', 'copy-two', 'destination']) {
      const other = open({ files, file, selected });
      assert.throws(() => other.transfer(saved.position, original.request));
      const local = other.transfer(null);
      assert.equal(other.transfer(local.position, { id: 2 }).ok, true);
      original.state.file = file;
      assert.throws(() => original.transfer(saved.position));
      original.state.file = 'original';
      assert.equal(original.transfer(saved.position).ok, true);
    }
  }
  const source = open({ files, file: 'copy-one', selected: 0 });
  const target = open({ files, file: 'destination', selected: 0 });
  const before = target.transfer(null);
  const copy = source.transfer(null);
  files.get('destination')[1] = files.get('copy-one')[1];
  assert.throws(() => target.transfer(before.position));
  assert.equal(source.transfer(copy.position).ok, true);
  assert.deepEqual(files.get('destination'), { 1: 'z', 3: 'b' });
  assert.deepEqual(files.get('copy-two'), { 1: 'z', 3: 'z' });
});

test('Отказ DocumentApp для одного автора и смена его позиции не мешают второму', () => {
  for (const selected of [null, 0]) {
    const files = sharedFiles();
    const first = open({ files, file: 'original', selected });
    const second = open({ files, file: 'original', selected });
    const saved = first.transfer(null);
    const own = second.transfer(null);
    // Read access may remain available after the external editor revokes
    // write access. Revalidation never grants permission to mutate.
    const hostEdit = value => {
      if (first.state.viewer) throw Error('Read only');
      files.get(first.state.file)[1] = value;
    };
    first.state.viewer = true;
    const verified = first.transfer(saved.position);
    assert.equal(verified.ok, true);
    assert.equal('canWrite' in verified, false);
    assert.throws(()=>hostEdit('q'), /Read only/);
    assert.deepEqual(files.get('original'), {1:'z',3:'z'});
    const reads = first.state.reads;
    first.state.appDenied = true;
    assert.throws(() => first.check(), /Проверьте доступ/);
    assert.throws(() => first.transfer(saved.position), /Проверьте доступ/);
    assert.equal(first.state.reads, reads);
    assert.equal(second.transfer(own.position).ok, true);
    first.state.appDenied = false;
    if (selected === null) first.state.offset = 3;
    else first.state.selected = 1;
    assert.throws(() => first.transfer(saved.position));
    assert.equal(first.transfer(null).ok, true);
    assert.equal(second.transfer(own.position).ok, true);
    assert.deepEqual(files.get('original'), { 1: 'z', 3: 'z' });
  }
});
