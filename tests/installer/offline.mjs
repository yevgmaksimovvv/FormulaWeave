import assert from 'node:assert/strict';
import { isAbsolute, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { examples } from '../../bench/cases.mjs';
import { cases, documentBytes, targetHash } from '../../bench/baseline-docx.mjs';
import { trial } from '../../bench/baseline-web.mjs';
import { parseFormula } from '../../src/core/index.js';

const folder = process.argv[2];
assert.ok(folder && isAbsolute(folder), 'Expected an absolute extracted ZIP directory');
const base = pathToFileURL(folder + sep).href;
const errors = [];
const browser = await chromium.launch({ headless: true, args: [
  '--disable-background-networking', '--disable-sync', '--disable-component-update',
  '--host-resolver-rules=MAP * ~NOTFOUND',
] });

async function profile(test) {
  const ctx = await browser.newContext({
    offline: true, serviceWorkers: 'block', permissions: [], acceptDownloads: true, locale: 'ru-RU',
  });
  try {
    ctx.setDefaultTimeout(15000);
    await ctx.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined });
      for (const kind of ['copy', 'cut', 'paste']) window.addEventListener(kind, event => {
        event.preventDefault();
        event.stopImmediatePropagation();
      }, true);
    });
    const local = req => req.method() === 'GET' &&
      (req.url().startsWith(base) || req.url().startsWith('blob:'));
    ctx.on('request', req => { if (!local(req)) errors.push('External request'); });
    await ctx.route('**/*', route => {
      if (local(route.request())) return route.continue();
      errors.push('Blocked request');
      return route.abort();
    });
    await ctx.routeWebSocket(/^wss?:/u, socket => {
      errors.push('WebSocket');
      return socket.close();
    });
    ctx.on('weberror', event => errors.push(event.error().message));
    ctx.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    await test(async () => {
      const page = await ctx.newPage();
      await page.goto(base + 'index.html');
      await page.locator('#editor').waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await source(page), '');
      return page;
    });
  } finally {
    await ctx.close();
  }
  assert.deepEqual(errors, []);
}

const source = page => page.locator('#source').inputValue();
const tree = text => parseFormula(text, 'latex').tree;
async function press(page, ...keys) {
  for (const key of keys) await page.keyboard.press(key);
}
async function focus(page, id) {
  await page.waitForFunction(id => document.activeElement?.id === id && document.hasFocus(), id);
}

async function roundtrip(page, input) {
  const find = selector => page.locator(selector);
  const preview = () => find('.ff-source textarea').inputValue();
  const math = () => find('.ff-expression math').evaluate(el => el.outerHTML);
  async function submit() {
    const agree = find('.ff-consent input');
    if (await agree.count()) await agree.check();
    await find('.ff-footer .primary').click();
    await find('.ff-dialog').waitFor({ state: 'hidden' });
  }

  await press(page, 'Alt+2');
  await focus(page, 'source');
  await find('#format').selectOption('latex');
  await find('#source').fill(input);
  assert.equal(await source(page), input);
  const expected = tree(input);
  assert.ok(expected);
  await find('.ff-trigger').click();
  await find('.ff-picker select').selectOption('latex');
  const approved = await preview();
  const rendered = await math();
  const [file] = await Promise.all([page.waitForEvent('download'), submit()]);
  const name = file.suggestedFilename();
  assert.match(name, /\.tex$/iu);
  const buffer = Buffer.concat(await (await file.createReadStream()).toArray());
  assert.deepEqual(buffer, Buffer.from(approved));
  assert.deepEqual(tree(approved), expected);

  await page.reload();
  await find('#editor').waitFor();
  assert.equal(await source(page), '');
  await find('.ff-trigger').click();
  await find('.ff-modes button:first-child').click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), find('.ff-input button').click(),
  ]);
  assert.equal(chooser.isMultiple(), false);
  await chooser.setFiles({ name, mimeType: 'text/plain', buffer });
  await find('.ff-output[aria-busy=false] .ff-source textarea').waitFor();
  assert.equal(await preview(), approved);
  assert.equal(await math(), rendered);
  assert.equal(await source(page), '');
  await submit();
  await focus(page, 'editor');
  assert.deepEqual(tree(await source(page)), expected);
}

try {
  for (const id of ['fraction', 'sum', 'padded']) {
    const { latex } = examples.find(item => item.id === id);
    await profile(async open => roundtrip(await open(), '\\(' + latex + '\\)'));
    console.log(id, '.tex OK');
  }
  // Match the visible text control in the document adapter experiment.
  await profile(async open => roundtrip(await open(), '\\(\\frac{8}{9}\\)'));
  console.log('Plain LaTeX control .tex OK');
  await profile(async open => {
    const a = await open();
    await press(a, 'Alt+2', 'x');
    await focus(a, 'source');
    const b = await open();
    await press(b, 'Alt+1', 'b');
    await focus(b, 'editor');
    await a.bringToFront();
    await focus(a, 'source');
    await press(a, 'End', '2');
    assert.equal(await source(a), 'x2');
    assert.equal(await source(b), 'b');
    await b.bringToFront();
    await focus(b, 'editor');
    await press(b, 'Control+z');
    assert.equal(await source(b), '');
    assert.equal(await source(a), 'x2');
    await press(b, 'Control+y');
    assert.equal(await source(b), 'b');
    await a.bringToFront();
    await focus(a, 'source');
    await press(a, 'Alt+1', 'End', '3');
    await focus(a, 'editor');
    assert.equal(await source(a), 'x23');
    assert.equal(await source(b), 'b');
  });
  console.log('Offline ZIP OK: reload, trees, focus, independent drafts and undo');
} finally {
  await browser.close();
}

const large = cases.find(sample => sample.count === 5000);
const run = await trial(large, Buffer.from(documentBytes(large)), new URL('index.html', base));
assert.deepEqual(run.errors, []);
assert.equal(run.mode, 'worker');
assert.equal(run.workers, 1);
assert.equal(run.documentSha256, targetHash(large));
console.log('Portable DOCX: 5000 verified replacements', run.documentSha256);
