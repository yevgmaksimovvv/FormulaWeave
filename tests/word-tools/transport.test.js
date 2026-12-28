import test from 'node:test';
import assert from 'node:assert/strict';
import { createWordTools } from '../../src/word-tools/index.js';
import { createToolsTransport } from '../../src/word-tools/transport.js';
import { Channel } from '../word/channel.js';

function setup(timeout = 500) {
  const host = new Channel();
  const win = { chrome: { webview: host }, location: { href: 'https://formulaweave.invalid/index.html' } };
  win.top = win;
  const status = { active: true, resets: 0 };
  const link = createToolsTransport({ webview: host, win, timeout,
    active: () => status.active, onInvalidate: () => ++status.resets });
  return { link, host, win, status };
}

function fixture() {
  return {
    ok: true, token: 'capture', name: 'Формулы.docx', items: [],
    fields: 0, pictures: 0, embedded: 0,
    numbering: { selected: null, placement: null, stale: 0, targets: [], references: 0,
      addError: 'Выберите уравнение.', linkError: '', updateError: '' },
  };
}

test('Служебное окно, фрейм, чужой экземпляр, произвольные поля и повторный запрос недоступны', async () => {
  const { host, win, link, status } = setup();
  const read = () => link.request('tools.scan', {});
  for (const change of [() => { win.top = {}; }, () => { win.location.href += '#docs'; },
    () => { win.chrome.webview = new Channel(); }, () => { status.active = false; }]) {
    const href = win.location.href;
    change();
    await assert.rejects(read());
    win.top = win; win.location.href = href; win.chrome.webview = host; status.active = true;
  }
  for (const [action, payload] of [['insert', {}], ['tools.scan', { refresh: 'true' }],
    ['tools.prepare', { token: 'test', picks: ['m1.1', 'm1.1'], text: 'T' }],
    ['tools.number', { token: 'test', code: 'SEQ X' }], ['tools.apply', { token: 'test', xml: 'x' }]]) {
    await assert.rejects(link.request(action, payload));
  }
  for (const scheme of ['h3.dot.right', 'continuous.dash.left', 'h1.dot.right\\x', null, ['h1.dot.left']]) {
    for (const action of ['tools.update', 'tools.number']) {
      await assert.rejects(link.request(action, { token: 'test', scheme }));
    }
  }
  await assert.rejects(link.request('tools.reference', { token: 'test', target: 'm1', scheme: 'h1.dot.right' }));
  assert.equal(host.sent.length, 0);
  const pending = read();
  await assert.rejects(read());
  host.reply(fixture(), 'formulaweave.word.1');
  host.reply(fixture());
  assert.equal((await pending).token, 'capture');
  assert.equal(host.sent.length, 1);
  link.dispose();
  await assert.rejects(read());
  assert.equal(host.listeners.size, 0);
});

test('Отказ при потере активности и подмене ответа, сброс и таймаут без повтора записи', async () => {
  const { host, link, status } = setup(15);
  for (const bad of [{ version: 2 }, { kind: 'new' }, { items: [{}] }, { token: null }, { items: Array(513).fill({}) }, { numbering: null }]) {
    const result = link.request('tools.scan', {});
    host.reply({ ...fixture(), ...bad });
    await assert.rejects(result);
  }
  const preparing = link.request('tools.prepare', { token: 'abc', picks: ['m1.1'], text: 'τ' });
  host.reply({ action: 'tools.invalidated' }, null);
  await assert.rejects(preparing);
  assert.equal(status.resets, 1);
  const gone = link.request('tools.scan', { refresh: true });
  status.active = false;
  host.reply(fixture());
  await assert.rejects(gone);
  status.active = true;
  await assert.rejects(link.request('tools.apply', { plan: 'plan' }), /вовремя/);
  host.reply({ ok: true, count: 1 });
  assert.equal(host.sent.filter(m => m.action === 'tools.apply').length, 1);
  link.dispose();
});

test('Неизвестный вариант вложенной записи не даёт разрешения на нумерацию', async t => {
  const { host, link } = setup();
  t.after(() => link.dispose());
  const scan = fixture();
  scan.items.push({
    id: 'm1', ordinal: 1, paragraph: 1, table: 0, row: 0, column: 0, place: 'main',
    section: 'Раздел', sectionId: 's1', readOnly: '', number: null, display: false, omml: 'T',
    slots: [{ key: 'm1.0', offset: 0, role: 'denominator', symbol: 'T' }],
  });
  Object.assign(scan.numbering, { selected: 'm1', placement: 'inline', addError: '' });
  Object.assign(scan.items[0], { chapter1: 500000, chapter2: 0 });
  Object.assign(scan.numbering, { scheme: 'continuous.dot.right', schemeError: '' });
  for (const patch of [{ chapter1: -1 }, { chapter2: 500001 }, { chapter1: 1.5 }, { chapter2: '1' },
    { scheme: 'h3.dot.left' }, { schemeError: 42 }]) {
    const bad = structuredClone(scan);
    Object.assign('scheme' in patch || 'schemeError' in patch ? bad.numbering : bad.items[0], patch);
    const pending = link.request('tools.scan', {});
    host.reply(bad);
    await assert.rejects(pending);
  }
  const control = link.request('tools.scan', {});
  host.reply(scan);
  assert.equal((await control).numbering.selected, 'm1');
  for (const extra of [{ kind: 'future' }, { version: 2 }, { action: 'tools.number' }]) {
    const plan = link.request('tools.prepare', { token: scan.token, picks: ['m1.0'], text: 'τ' });
    host.reply({ ok: true, plan: 'plan', count: 1, changes: [{ target: 'm1', before: 'T', after: 'τ', ...extra }] });
    await assert.rejects(plan);
    for (const pick of [s => s.items[0], s => s.items[0].slots[0], s => s.numbering,
      s => (s.numbering.targets[0] = { target: 'm1', number: '1', expected: '1' })]) {
      const bad = structuredClone(scan);
      Object.assign(pick(bad), extra);
      const pending = link.request('tools.scan', {});
      host.reply(bad);
      await assert.rejects(pending);
      const calls = [];
      const tools = createWordTools(async action => {
        calls.push(action);
        return calls.length === 1 ? scan : bad;
      }, {});
      await tools.refresh();
      await assert.rejects(tools.refresh());
      assert.equal(tools.snapshot, null);
      await assert.rejects(tools.number());
      assert.deepEqual(calls, ['tools.scan', 'tools.scan']);
    }
  }
});
