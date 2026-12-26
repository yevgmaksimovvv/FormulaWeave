import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createInterface } from 'node:readline';
import { installExchange } from '../../src/word/exchange.js';
import { Channel } from './channel.js';

const webview = new Channel();
const location = { href: 'https://formulaweave.invalid/word-exchange.html' };
const win = { location, chrome: { webview } };
win.top = win;
const embedded = process.argv[3];
let dispose;
if (embedded) {
  // Выполняем тот же скрипт, который получил бы отдельный локальный WebView.
  // Контекст не предоставляет DOM редактора, сети, Node API или буфера.
  runInNewContext(await readFile(embedded, 'utf8'), { window: win }, {
    timeout: 5000, contextCodeGeneration: { strings: false, wasm: false },
  });
  assert.equal(webview.listeners.size, 1, 'release listener');
} else dispose = installExchange(win);
const child = spawn(process.argv[2], [embedded ? '--exchange-release' : '--exchange'],
  { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
const ended = once(child, 'close');
const requests = createInterface({ input: child.stdout });
const stages = [];
try {
  for await (const line of requests) {
    const data = JSON.parse(line);
    stages.push(data.kind);
    webview.reply(data, data.id);
    assert.equal(webview.sent.length, 1);
    const answer = webview.sent.shift();
    assert.equal(answer.id, data.id);
    assert.equal(answer.token, data.token);
    assert.equal(answer.kind, data.kind === 'hello' ? 'ready' : data.kind);
    child.stdin.write(JSON.stringify(answer) + '\n');
  }
  assert.deepEqual(stages, ['hello', 'copy', 'paste', 'paste',
    ...Array(4).fill(['copy', 'paste']).flat(), 'paste']);
} finally {
  dispose?.();
  child.stdin.end();
  const [code] = await ended;
  assert.equal(code, 0);
}
console.log((embedded ? 'Release DLL' : 'Source') + ': handshake, Word → LaTeX, Docs → OMML, undo, math asterisk, argument notices.');
