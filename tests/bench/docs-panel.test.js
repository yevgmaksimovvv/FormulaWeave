import assert from 'node:assert/strict';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import test from 'node:test';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import { examples } from '../../bench/cases.mjs';
import { checkOffice } from '../../bench/check.mjs';
import { probe } from '../../bench/docs-panel/build.mjs';
import { previewExport, previewFile, readLocalFile } from '../../src/files/model.js';
import { createSession } from '../../src/ui/session.js';

const files = probe();
const samples = examples.filter(item => ['fraction', 'sum', 'padded'].includes(item.id));
const wrap = text => '\\(' + text + '\\)';

// Две независимые среды, без доступа к приложению, сети и буферу.
// Модель документа умеет только читать выделение и индексы двух его предков.
function open(source, overrides = {}, globals = {}) {
  const state = { file: 'private-file', tab: 'private-tab', row: 1, column: 0,
    before: 'private-prefix ', after: ' private-suffix', source, type: 'TEXT', reads: 0, ...overrides };
  const body = { getType: () => 'BODY_SECTION', getChildIndex: () => state.row };
  const paragraph = { getType: () => 'PARAGRAPH', getParent: () => body, getChildIndex: () => state.column };
  const text = { getType: () => state.type, asText: () => text, getParent: () => paragraph,
    getText: () => state.before + state.source + state.after };
  const range = { getElement: () => text, isPartial: () => Boolean(state.before || state.after),
    getStartOffset: () => state.before.length,
    getEndOffsetInclusive: () => state.before.length + state.source.length - 1 };
  const doc = {
    getId: () => state.file, getActiveTab: () => ({ getId: () => state.tab }),
    getSelection() {
      state.reads++;
      if (state.denied) throw Error('private-service-error');
      return state.missing ? null : { getRangeElements: () => state.multiple ? [range, range] : [range] };
    },
  };
  let html;
  const server = runInNewContext(files['Code.gs'] + '\n({ showProbe_, readSelection })', {
    Utilities: { getUuid: randomUUID, DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (algo, input, charset) => createHash(algo).update(input, charset).digest(),
      base64EncodeWebSafe: bytes => bytes.toString('base64url') },
    DocumentApp: { getActiveDocument: () => doc, getUi: () => ({ showSidebar: value => { html = value; } }),
      ElementType: { TEXT: 'TEXT', PARAGRAPH: 'PARAGRAPH', BODY_SECTION: 'BODY_SECTION' } },
    HtmlService: {
      createHtmlOutputFromFile: name => ({ getContent: () => files[name + '.html'] }),
      createTemplateFromFile: name => ({
        evaluate() {
          const content = files[name + '.html'].replace(/<\?(!?)= (\w+) \?>/g, (_, raw, key) => {
            if (raw) assert.equal(key, 'client');
            else assert.match(this[key], /^[\w-]+$/);
            return this[key];
          });
          return { setTitle: () => content };
        },
      }),
    },
  });
  server.showProbe_();
  const dataset = Object.fromEntries([...html.matchAll(/data-(\w+)="([^"]+)"/g)].map(m => m.slice(1)));
  const controls = Object.fromEntries([...html.matchAll(/id="(\w+)"/g)].map(m => [m[1], { value: '' }]));
  const calls = [], events = {};
  const run = {
    withFailureHandler(fail) { this.fail = fail; return this; },
    withSuccessHandler(success) { this.success = success; return this; },
    readSelection(request) { calls.push(structuredClone(request)); },
  };
  const client = createContext({
    setTimeout, clearTimeout, TextEncoder, btoa, crypto: webcrypto, ...globals,
    google: { script: { run } },
    document: { body: { dataset }, getElementById: id => controls[id] },
    window: { addEventListener: (name, handler) => { events[name] = handler; } },
  });
  runInContext(html.match(/<script>([\s\S]+?)<\/script>/)[1], client);
  function deliver(reply) {
    client.wire = JSON.stringify(reply);
    const data = runInContext('JSON.parse(wire)', client);
    return { data, verification: run.success(data) };
  }
  return { state, html, controls, calls, events, run, deliver, server };
}

test('Стенд запрашивает доступ только к текущему документу и интерфейсу', () => {
  assert.deepEqual(JSON.parse(files['appsscript.json']).oauthScopes, [
    'https://www.googleapis.com/auth/documents.currentonly',
    'https://www.googleapis.com/auth/script.container.ui',
  ]);
  assert.doesNotMatch(files['Panel.html'], /\b(?:href|src)\s*=/i);
});

test('В панель попадает только одна запись. После повторного чтения .tex структура сохраняется', async () => {
  for (const sample of samples) {
    const source = wrap(sample.latex);
    for (const position of [{}, { before: '', after: '' }]) {
      const { calls, controls, server, deliver, html } = open(source, position);
      assert.equal(calls.length, 0);
      assert.ok(!html.includes(source));
      const pending = controls.read.onclick();
      await controls.read.onclick();
      assert.equal(calls.length, 1);
      const [request] = calls;
      assert.deepEqual(Object.keys(request).sort(), ['action', 'documentId', 'id', 'target', 'version', 'windowId']);
      const expected = createHash('sha256').update(JSON.stringify([request.windowId, request.target, source])).digest('base64url');
      assert.equal(html.match(/data-check="([^"]+)"/)?.[1], expected);
      const reply = server.readSelection(request);
      assert.deepEqual(structuredClone(reply.formula), { version: 1, source, format: 'latex', warnings: [] });
      assert.doesNotMatch(JSON.stringify([html, request, reply]), /private-/);
      deliver(reply);
      await pending;
      assert.match(controls.status.textContent, /разобран локально/);
      if (sample.id === 'padded') assert.match(controls.status.textContent, /пустые ячейки/);
      deliver({ ...reply, formula: { ...reply.formula, source: wrap('wrong') } });
      assert.equal(controls.source.value, source);
      controls.stop.onclick();
      assert.equal(controls.source.value, source);

      const session = createSession();
      session.setDraft(controls.source.value, 'latex');
      const draft = session.current.draft;
      const saved = previewExport(draft, 'latex');
      const reopened = previewFile(await readLocalFile(new File([saved.text], 'sample.tex')));
      assert.equal(draft.source, source);
      assert.equal(saved.outcome.receiver, null);
      assert.deepEqual(reopened.tree, draft.tree);
      assert.equal(checkOffice(sample, previewExport(draft, 'omml').text), 'preserved');
    }
  }
});

test('Подмена только текста первого ответа блокирует загрузку даже при верном токене', async () => {
  for (const source of [wrap('y'), 'plain', wrap('x') + wrap('y'), wrap('x'.repeat(4093))]) {
    const { controls, calls, deliver, server } = open(wrap('x'));
    const pending = controls.read.onclick();
    const reply = server.readSelection(calls[0]);
    deliver({ ...reply, formula: { ...reply.formula, source } });
    await pending;
    assert.equal(controls.source.value, '');
    assert.match(controls.status.textContent, /Проверьте доступ/);
    deliver(reply);
    assert.equal(controls.source.value, '');
  }
});

test('Без Web Crypto запрос не уходит, ошибка SHA-256 не открывает текст', async () => {
  for (const crypto of [undefined, { subtle: { digest: async () => { throw Error('private-error'); } } }]) {
    const { controls, calls, deliver, server } = open(wrap('x'), {}, { crypto });
    const pending = controls.read.onclick();
    assert.equal(calls.length, crypto ? 1 : 0);
    if (crypto) deliver(server.readSelection(calls[0]));
    await pending;
    assert.equal(controls.source.value, '');
    assert.match(controls.status.textContent, /Проверьте доступ/);
    assert.doesNotMatch(controls.status.textContent, /private-/);
  }
});

test('Во время сверки отмена, тайм-аут и повторная доставка исключают поздний показ', async () => {
  for (const event of ['stop', 'pagehide', 'timeout', 'duplicate', 'failure', 'mutate']) {
    const gate = Promise.withResolvers();
    let expire, checks = 0;
    const crypto = { subtle: { async digest(...args) {
      checks++;
      await gate.promise;
      return webcrypto.subtle.digest(...args);
    } } };
    const source = wrap('𝑥+α');
    const { controls, events, run, calls, deliver, server } = open(source, {}, {
      crypto, setTimeout(fn, ms) { assert.equal(ms, 15000); expire = fn; }, clearTimeout() {},
    });
    const pending = controls.read.onclick();
    const reply = server.readSelection(calls[0]);
    const { data, verification } = deliver(reply);
    assert.equal(checks, 1);
    assert.equal(controls.source.value, '');
    if (event === 'stop') controls.stop.onclick();
    if (event === 'pagehide') events.pagehide();
    if (event === 'timeout') expire();
    if (event === 'duplicate') deliver(reply);
    if (event === 'failure') run.fail(Error());
    if (event === 'mutate') data.formula.source = wrap('other');
    gate.resolve();
    await verification;
    await pending;
    assert.equal(checks, 1);
    assert.equal(controls.source.value, event === 'mutate' ? source : '', event);
    if (event === 'stop' || event === 'pagehide') assert.match(controls.status.textContent, /отключена/);
  }
});

test('При ошибке разбора остаётся точный текст выделения', async () => {
  const source = wrap('\\frac{x}{');
  const { controls, calls, deliver, server } = open(source);
  const pending = controls.read.onclick();
  deliver(server.readSelection(calls[0]));
  await pending;
  assert.equal(controls.source.value, source);
  assert.match(controls.status.textContent, /Исходник остался/);
});

test('Отказ в доступе, смена документа или выделения блокируют передачу текста', async () => {
  const formula = wrap('x');
  for (const change of [{ denied: true }, { file: 'copy' }, { tab: 'second' }, { row: 2 }, { column: 1 },
    { missing: true }, { multiple: true }, { type: 'EQUATION' }, { source: wrap('y') },
    { before: formula + ' ', after: '' }]) {
    const { state, controls, calls, server, run } = open(formula, { before: '', after: ' ' + formula });
    const pending = controls.read.onclick();
    Object.assign(state, change);
    assert.throws(() => server.readSelection(calls[0]), /Выделение недоступно/);
    if (change.file || change.tab) assert.equal(state.reads, 1);
    run.fail(Error('private-service-error'));
    await pending;
    assert.equal(controls.source.value, '');
    assert.match(controls.status.textContent, /Проверьте доступ/);
    assert.doesNotMatch(controls.status.textContent, /private-/);
  }
});

test('Неизвестный объект и лишний текст не открывают панель. У сервера нет команды записи', async () => {
  for (const type of ['EQUATION', 'INLINE_IMAGE', 'future']) assert.throws(() => open(wrap('x'), { type }));
  for (const value of ['x', wrap(''), wrap('x') + ' ' + wrap('y'), wrap('x\nz'), wrap('x'.repeat(4093))]) {
    assert.throws(() => open(value));
  }
  const { calls, controls, server } = open(wrap('x'));
  const pending = controls.read.onclick();
  for (const patch of [{ action: 'insert' }, { action: 'replace' }, { action: 'undo' }, { version: 2 },
    { document: 'whole' }, { target: 'other' }, { windowId: randomUUID() }]) {
    assert.throws(() => server.readSelection({ ...calls[0], ...patch }), /Выделение недоступно/);
  }
  controls.stop.onclick();
  await pending;
});

test('Подмена первого ответа, отключение и уход со страницы не оставляют исходник чужой цели', async () => {
  for (const change of [{ windowId: randomUUID() }, { documentId: 'other' }, { token: 'other' },
    { formula: { version: 1, format: 'future', source: 'x', warnings: [] } }, 'stop', 'pagehide']) {
    const { controls, calls, events, deliver, server } = open(wrap('x'));
    const pending = controls.read.onclick();
    const reply = server.readSelection(calls[0]);
    if (change === 'stop') controls.stop.onclick();
    if (change === 'pagehide') events.pagehide();
    deliver(typeof change === 'string' ? reply : { ...reply, ...change });
    await pending;
    assert.equal(controls.source.value, '');
    assert.equal(calls.length, 1);
  }
});
