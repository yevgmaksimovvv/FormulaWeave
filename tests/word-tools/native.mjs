// Real protocol on both sides. The test executable binds a synthetic
// document, never a Word instance. No network or clipboard is used.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { createToolsTransport } from '../../src/word-tools/transport.js';
import { createWordTools } from '../../src/word-tools/index.js';
import * as docx from '../../src/docx/index.js';

const child = spawn(process.argv[2], ['--bridge'], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
const done = once(child, 'close');
const responses = createInterface({ input: child.stdout });
const webview = new EventTarget();
webview.postMessage = data => child.stdin.write(JSON.stringify(data) + '\n');
responses.on('line', text => webview.dispatchEvent(new MessageEvent('message', { data: JSON.parse(text) })));
const win = { location: { href: 'https://formulaweave.invalid/index.html' }, chrome: { webview } };
win.top = win;
const transport = createToolsTransport({ webview, win, active: () => true, onInvalidate: () => {}, timeout: 5000 });
const model = createWordTools(transport.request, docx);
try {
  const snapshot = await model.refresh();
  assert.equal(snapshot.name, 'Расчёт.docx');
  assert.equal(snapshot.items.length, 1);
  const hits = model.search({ symbol: 'T', role: 'denominator', sectionId: snapshot.sections[0].id });
  assert.equal(hits.length, 1);
  assert.ok(hits[0].canReplace);
  const plan = await model.prepare(hits, 'τ');
  assert.ok(plan.changes[0].after.mathml.includes('τ'));
  assert.equal((await model.apply(plan)).count, 1);
  await assert.rejects(model.apply(plan));
  await model.refresh({ explicit: true });
  assert.equal(model.search({ symbol: 'T' }).length, 0);
  assert.equal(model.search({ symbol: 'τ', role: 'denominator' }).length, 1);
  console.log('OK. C# → клиент Word → модуль DOCX → проверка и запись в модель C#.');
} finally {
  transport.dispose();
  child.stdin.end();
  const [code] = await done;
  assert.equal(code, 0);
}
