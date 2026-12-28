// Real protocol on both sides. The test executable binds a synthetic
// document, never a Word instance. No network or clipboard is used.
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { createToolsTransport } from '../../src/word-tools/transport.js';
import { createWordTools } from '../../src/word-tools/index.js';
import * as docx from '../../src/docx/index.js';

import { xmlText } from '../docx/fixtures.js';
import { documentBytes, wordInventory } from '../docx/navigator.mjs';

// Standalone OMML may have extra namespace declarations in Word. These fixtures
// contain only single visible letters and one omitted phantom.
function comparable(scan) {
  return { ...scan, items: scan.items.map(({ omml, ...row }) => ({ ...row,
    text: omml === null ? null : docx.searchOmml(omml)[0].matched,
  })) };
}
for (const moved of [false, true]) {
  const bytes = documentBytes(moved);
  const input = '<pkg:package xmlns:pkg="http://schemas.microsoft.com/office/2006/xmlPackage">' +
    '<pkg:part pkg:name="/word/document.xml"><pkg:xmlData>' + xmlText(bytes) +
    '</pkg:xmlData></pkg:part></pkg:package>';
  const result = spawnSync(process.argv[2], ['--inventory'], { input, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const native = comparable(JSON.parse(result.stdout));
  assert.deepEqual(native, comparable(wordInventory(bytes)));
  assert.deepEqual([native.fields, native.pictures, native.embedded], [13, 1, 1]);
  const first = native.items.filter(row => row.number === '1');
  assert.deepEqual(first.map(row => [row.id, row.paragraph, row.text]), [[moved ? 'm13' : 'm1', moved ? 15 : 2, 'x']]);
}
console.log('OK. BatchSource и DOCX до и после перестановки абзацев.');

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
