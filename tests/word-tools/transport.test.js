import test from 'node:test';
import assert from 'node:assert/strict';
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
