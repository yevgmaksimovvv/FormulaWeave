import assert from 'node:assert/strict';
import {firstRun} from '../build/first-run.mjs';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { browser, word, verify } from '../../scripts/web-build.mjs';

const before = process.argv[2];
const site = process.argv[3] ? resolve(process.argv[3]) : browser;
await verify({ site });
const engine = await chromium.launch({ headless: true, args: [
  '--disable-background-networking', '--disable-sync', '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND',
] });

async function run(folder, nested, formula, first) {
  const base = nested ? 'https://example.invalid/tools/math/v1/' : pathToFileURL(folder + sep).href;
  const paths = new Map((await readdir(folder, { recursive: true }))
    .map(name => [base + name.split(sep).join('/'), join(folder, name)]));
  const context = await engine.newContext({ offline: true, permissions: [], serviceWorkers: 'block', locale: 'ru-RU' });
  const errors = [];
  try {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined });
      for (const type of ['cut', 'copy', 'paste']) window.addEventListener(type, event => {
        event.preventDefault();
        event.stopImmediatePropagation();
      }, true);
      // A file or nested site must never start a Word session, even with this API present.
      window.chrome ??= {};
      const channel = new EventTarget();
      channel.postMessage = () => { throw Error('Unexpected Word message'); };
      Object.defineProperty(window.chrome, 'webview', { value: channel });
      window.addEventListener('input', event => {
        if (event.target.id === 'source') window.firstInput = performance.now();
      }, true);
    });
    await context.route('**/*', route => {
      const url = route.request().url();
      if (paths.has(url) && route.request().method() === 'GET') {
        return nested ? route.fulfill({ path: paths.get(url) }) : route.continue();
      }
      errors.push(url);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('requestfailed', request => errors.push(request.url()));
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(base + 'index.html');
    await page.locator('#source').fill(formula);
    const result = await page.evaluate(async () => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const end = performance.now();
      return { fromStart: end, fromInput: end - window.firstInput, value: document.querySelector('#editor').value };
    });
    assert.ok(result.fromInput > 0);
    assert.equal(result.value, formula);
    assert.equal(await page.locator('#word-selection, #word-insert, #word-tools').count(), 0);
    assert.ok(await page.locator('#copy').isEnabled());
    // The presence of a WebView API alone does not identify a Word storage profile.
    if (folder === site || folder === word) {
      assert.equal(await page.locator('#library .fw-profile').textContent(), 'Профиль браузера');
    }
    await page.evaluate(() => document.fonts.ready);
    if (first) await firstRun(page,first);
    assert.deepEqual(errors, []);
    return result;
  } finally { await context.close(); }
}

try {
  const inputs = ['x+1', '\\frac{\\sqrt{x+1}}{y-2}'];
  const results = [];
  for (const [mode, folder, nested] of [['file', site, false], ['nested', site, true], ['shortcut', word, false]]) {
    const versions = { after: folder };
    if (before) versions.before = resolve(before);
    for (let i = 0; i < (before ? 12 : 2); i++) {
      const order = Object.entries(versions);
      if (i % 4 >= 2) order.reverse();
      for (const [version, path] of order) {
        results.push({ mode, version, ...await run(path, nested, inputs[i % 2], !before && i === 0 && mode) });
      }
    }
    for (const [version, path] of Object.entries(versions)) {
      const js = (await readFile(join(path, 'app.js'))).length;
      const css = (await readFile(join(path, 'app.css'))).length;
      const runs = results.filter(r => r.mode === mode && r.version === version);
      const median = key => {
        const times = runs.map(r => r[key]).sort((a, b) => a - b);
        return (times[times.length / 2 - 1] + times[times.length / 2]) / 2;
      };
      console.log(JSON.stringify({ engine: engine.version(), mode, version, js, css,
        medianStart: median('fromStart'), medianInput: median('fromInput'), runs }));
    }
  }
} finally { await engine.close(); }
