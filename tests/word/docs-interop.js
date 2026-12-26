import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { installExchange } from '../../src/word/exchange.js';
import { Channel } from './channel.js';

const webview = new Channel();
const location = { href: 'https://formulaweave.invalid/word-exchange.html' };
const win = { location, chrome: { webview } };
win.top = win;
const dispose = installExchange(win);
const child = spawn(process.argv[2], ['--exchange'], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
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
  assert.deepEqual(stages, ['hello', 'copy', 'paste']);
} finally {
  dispose();
  child.stdin.end();
  const [code] = await ended;
  assert.equal(code, 0);
}
console.log('Docs exchange: handshake, Word → LaTeX, Docs → OMML, one undo step.');
