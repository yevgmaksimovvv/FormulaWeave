import test from 'node:test';
import assert from 'node:assert/strict';
import { localAdapter } from '../../src/hosts/local.js';
import { createDocumentAdapter } from '../../src/hosts/adapter.js';
import { createDocsModel } from '../../src/hosts/docs-model.js';
import { createWordClient } from '../../src/word/client.js';
import { createSession } from '../../src/ui/session.js';
import { serializeFormula } from '../../src/core/index.js';
import { fileOutcome, wordOutcome } from '../../src/core/result.js';
import { Channel, omml } from '../word/channel.js';

const source = '\\frac{\\sqrt{x+1}}{y-3}';
const formula = { version: 1, source, format: 'latex', warnings: [] };
const xml = omml(source);
const none = { read: false, insert: false, replace: false, undo: false };

test('Одна дробь в редакторе и моделях Docs и Word. Запись подтверждает только сверка Word', async t => {
  const local = localAdapter(), session = createSession();
  session.setDraft(source, 'latex');
  const draft = session.current.draft;
  assert.equal(serializeFormula(draft.tree, 'omml').text, xml);
  assert.deepEqual(local.capabilities, none);
  const saved = fileOutcome(draft.format);
  assert.equal(saved.expected.kind, 'text');
  assert.equal(saved.receiver, null);

  const docsChannel = new Channel(), wordChannel = new Channel();
  const docs = createDocsModel({ channel: docsChannel });
  const word = createWordClient({ webview: wordChannel });
  t.after(() => { docs.dispose(); word.dispose(); });
  assert.deepEqual(docs.capabilities, { ...none, read: true });
  assert.deepEqual(word.capabilities, { ...none, read: true, insert: true, replace: true });
  const imported = docs.execute('read');
  assert.deepEqual(Object.keys(docsChannel.sent[0]).sort(), ['action', 'id', 'version']);
  docsChannel.reply({ ok: true, token: 'docs.1', formula });
  const item = await imported;
  assert.equal(item.kind, 'formula');
  assert.equal(item.outcome, undefined);
  assert.equal(item.token, undefined);
  const other = createSession();
  other.setDraft(item.source, item.format);
  assert.deepEqual(other.current.draft.tree, draft.tree);
  for (const command of ['undo', 'insert', 'replace', 'save', 'constructor']) {
    await assert.rejects(docs.execute(command, { revision: item.revision, omml: xml }));
    await assert.rejects(local.execute(command, { source }));
  }
  assert.equal(docsChannel.sent.length, 1);
  assert.equal(wordChannel.sent.length, 0);
  const first = word.execute('read');
  wordChannel.select('caret');
  const { revision } = await first;
  assert.equal(wordOutcome.receiver, null);
  const write = word.execute('insert', { revision, omml: xml });
  assert.deepEqual(Object.keys(wordChannel.sent[1]).sort(),
    ['action', 'documentId', 'id', 'omml', 'token', 'version', 'windowId']);
  assert.equal(wordChannel.sent[1].omml, xml);
  wordChannel.select('equation', { omml: xml });
  const inserted = await write;
  assert.deepEqual(inserted.outcome.receiver, { kind: 'native-equation', check: 'readback', edit: null });
  assert.equal(saved.receiver, null);
  assert.equal(session.current.draft.source, source);
  const edit = word.execute('replace', { revision: inserted.revision, omml: xml });
  wordChannel.select('equation', { omml: xml });
  assert.equal((await edit).outcome.receiver.check, 'readback');
});

test('Отключённый адаптер не подписывается на сообщения и не получает исходник', async () => {
  const channel = new Channel();
  for (const client of [createDocumentAdapter({ host: 'local', channel }),
    createDocumentAdapter({ host: 'future', channel }), createWordClient({ webview: null }), createDocsModel()]) {
    assert.deepEqual(client.capabilities, none);
    for (const command of ['read', 'insert', 'replace', 'undo']) await assert.rejects(client.execute(command, formula));
    assert.equal(channel.listeners.size, 0);
    assert.deepEqual(channel.sent, []);
    client.dispose();
  }
});

test('Входные сообщения Docs не могут объявить возможность записи или принести весь документ', async t => {
  const channel = new Channel(), docs = createDocsModel({ channel });
  t.after(() => docs.dispose());
  for (const patch of [{ version: 2 }, { action: 'insert' }, { document: 'whole file' }, { capabilities: { insert: true } },
    { formula: { ...formula, token: 'granted' } }, { formula: { ...formula, format: 'future' } },
    { formula: { ...formula, version: null } }, { windowId: '' }, { token: null }]) {
    const read = docs.execute('read');
    channel.reply({ ok: true, token: 't1', formula, ...patch });
    await assert.rejects(read);
  }
  const late = docs.execute('read');
  docs.invalidate();
  channel.reply({ ok: true, token: 't2', formula });
  await assert.rejects(late);
  await assert.rejects(docs.execute('insert', { omml: xml }));
  assert.ok(channel.sent.every(message => message.action === 'selection'));
});

test('Ответ не из этого окна, от старого хоста или с другой целью блокирует повторную запись', async t => {
  const webview = new Channel(), client = createWordClient({ webview });
  t.after(() => client.dispose());
  for (const patch of [{ windowId: 'w2' }, { documentId: 'd2' }, { token: 'old' }, { previousToken: 'stale' },
    { previousToken: undefined }, { version: undefined }, { action: 'replace' }, { extra: 'unexpected' }]) {
    const read = client.selection();
    webview.select('caret', { token: 'old' });
    const target = await read;
    const write = client.insert({ revision: target.revision, omml: xml });
    const last = webview.sent.at(-1);
    webview.reply({ ok: true, token: 'new', kind: 'equation', omml: xml, ...patch });
    await assert.rejects(write, /проверьте документ/);
    webview.reply({ ok: true, token: 'late', kind: 'equation', omml: xml });
    await assert.rejects(client.insert({ revision: target.revision, omml: xml }));
    assert.equal(webview.sent.at(-1), last);
  }
});

test('Запоздалый ответ и чужая ревизия не меняют цель. Явное чтение может сменить документ', async t => {
  const a = new Channel(), b = new Channel();
  const client = createWordClient({ webview: a }), other = createWordClient({ webview: b });
  t.after(() => { client.dispose(); other.dispose(); });
  const first = client.selection(), second = other.selection();
  a.select('caret');
  b.select('caret', { windowId: 'w2', documentId: 'd2' });
  const target = await first;
  const otherTarget = await second;
  assert.notEqual(target.bindingMark, otherTarget.bindingMark);
  const options = { revision: target.revision, omml: xml };
  await assert.rejects(other.insert(options));
  await assert.rejects(client.execute('replace', options));
  await assert.rejects(client.execute('undo'));
  await assert.rejects(client.execute('unexpected', options));
  await assert.rejects(client.execute('insert', { ...options, document: 'all' }));
  assert.equal(a.sent.length, 1);
  assert.equal(b.sent.length, 1);
  const next = client.selection();
  a.reply({ ok: true, token: 'late', kind: 'caret' }, a.sent[0].id);
  assert.equal(client.state.status, 'reading');
  a.select('caret', { documentId: 'd2' });
  await assert.rejects(next);
  const explicit = client.selection({ explicit: true });
  assert.equal(a.sent.at(-1).documentId, undefined);
  a.select('caret', { documentId: 'd2', windowId: 'w2' });
  const fresh = await explicit;
  const update = client.insert({ revision: fresh.revision, omml: xml });
  assert.equal(a.sent.at(-1).documentId, 'd2');
  assert.equal(a.sent.at(-1).windowId, 'w2');
  a.select('equation', { omml: xml, documentId: 'd2', windowId: 'w2' });
  const confirmed = await update;
  assert.equal(fresh.bindingMark, otherTarget.bindingMark);
  assert.equal(confirmed.bindingMark, fresh.bindingMark);
  a.reply({ ok: false, error: 'Двойной ответ' });
  assert.equal(client.state.revision, confirmed.revision);
  assert.equal(client.state.status, 'ready');
  const back = client.selection({ explicit: true });
  a.select('caret');
  assert.equal((await back).bindingMark, target.bindingMark);
  const native = client.selection({ explicit: true });
  a.select('caret', { windowId: '1'.repeat(32) + '.0123456789', documentId: '2'.repeat(32) + '.0123456789' });
  assert.equal((await native).bindingMark, '0123456789');
  client.dispose();
  assert.deepEqual(client.capabilities, none);
  await assert.rejects(client.execute('read'));
  assert.equal(a.listeners.size, 0);
});

test('Черновик и сохранённая формула не восстанавливают одноразовое право записи', async t => {
  const webview = new Channel(), client = createWordClient({ webview });
  t.after(() => client.dispose());
  const pending = client.selection();
  webview.select('caret');
  const { revision } = await pending;
  client.invalidate();
  const session = createSession();
  session.setDraft(source, 'latex', { context: 'word.' + revision });
  session.clear();
  session.undo();
  assert.equal(session.current.draft.source, source);
  await assert.rejects(client.insert({ revision, omml: xml }));
  await assert.rejects(client.insert({ revision, omml: xml, token: 'token.1' }));
  assert.equal(webview.sent.length, 1);
});
