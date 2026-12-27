import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { browser, word, verify } from '../../scripts/web-build.mjs';
import { demoDocx, openDocx } from '../../src/docx/index.js';
import { basic, sample } from './fixtures.js';

// Serve only receipt-listed browser resources, under a nested path. No
// directory traversal, arbitrary files, user data or external requests.
const { files } = await verify();
const paths = new Map(await Promise.all(Object.keys(files.browser).map(async name =>
  ['/v1/editor/' + name, await readFile(join(browser, name))])));
const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', woff2: 'font/woff2' };
const engine = await chromium.launch({ args: [
  '--disable-background-networking', '--disable-sync', '--disable-component-update',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
] });
const server = createServer((req, res) => {
  const data = paths.get(req.url);
  if (!data || req.method !== 'GET') return res.writeHead(404).end();
  res.setHeader('content-type', types[req.url.split('.').at(-1)] ?? 'text/plain');
  res.end(data);
});

function isolate(scenario) {
  Object.defineProperty(navigator, 'clipboard', { value: {} });
  for (const kind of ['cut', 'copy', 'paste']) window.addEventListener(kind, e => {
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  const state = window.probe = { urls: [], commands: [], pages: [] };
  if (scenario === 'missing') { window.Worker = undefined; return; }
  window.Worker = class extends Worker {
    constructor(url, options) {
      state.urls.push(url);
      if (scenario === 'throws') throw new DOMException('Denied', 'SecurityError');
      super(url, options);
      const requests = new Map();
      state.crash = () => this.dispatchEvent(new ErrorEvent('error', { cancelable: true }));
      this.postMessage = (data, transfer) => {
        const { id, command } = data;
        state.commands.push(command.type);
        requests.set(id, command.type);
        if (command.type === 'confirm' && state.stale) command.planId = state.stale;
        super.postMessage(data, transfer);
        if (command.type === 'open' && command.bytes instanceof ArrayBuffer) state.remaining = command.bytes.byteLength;
      };
      this.addEventListener('message', event => {
        const { id, result } = event.data;
        const type = requests.get(id);
        if (scenario === 'silent' && event.data.ready) event.stopImmediatePropagation();
        if (!type) return;
        if (result?.groups) state.pages.push(result.groups.length);
        if (result?.planId) state.plan = result.planId;
        if (state.invalid === type) { state.invalid = null; result.revision++; }
        if (state.hold !== type) return;
        event.stopImmediatePropagation();
        state.hold = null;
        const receive = this.onmessage;
        state.release = () => {
          state.release = null;
          receive(event);
        };
      });
    }
  };
}

async function check(scenario, folder = browser) {
  const site = ['static', 'policy'].includes(scenario);
  const base = site ? 'http://127.0.0.1:' + server.address().port + '/v1/editor/' :
    pathToFileURL(folder + sep).href;
  const allowed = new Set(Object.keys(files.browser).map(name => base + name));
  const context = await engine.newContext({ offline: !site, serviceWorkers: 'block', permissions: [] });
  const errors = [];
  try {
    await context.addInitScript(isolate, scenario);
    await context.route('**/*', async route => {
      const request = route.request();
      if (!allowed.has(request.url()) || request.method() !== 'GET') {
        errors.push(request.url());
        return route.abort();
      }
      if (scenario === 'policy' && request.url() === base + 'index.html') {
        return route.fulfill({ contentType: 'text/html', body: paths.get('/v1/editor/index.html'),
          headers: { 'Content-Security-Policy': "worker-src 'none'" } });
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => {
      if (m.type() === 'error' && !(scenario === 'policy' && m.text().includes('worker-src'))) errors.push(m.text());
    });
    const downloads = [];
    page.on('download', file => downloads.push(file));
    const dw = id => page.locator('#dw-' + id);
    const idle = () => page.locator('#docx[aria-busy=false]').waitFor();
    const click = async id => { await dw(id).click(); await idle(); };
    const hold = type => page.evaluate(type => { window.probe.hold = type; }, type);
    const held = () => page.waitForFunction(() => !!window.probe.release);
    const release = () => page.evaluate(() => window.probe.release());
    const upload = (bytes, name) => dw('file').setInputFiles({ name, buffer: Buffer.from(bytes), mimeType: 'application/octet-stream' });
    await page.goto(base + 'index.html');
    await page.locator('[aria-controls=docx]').click();
    assert.deepEqual(await page.evaluate(() => window.probe.urls), []);
    if (scenario === 'interrupt') {
      await hold('open');
      await dw('demo').click();
      await held();
      assert.match(await dw('stage').innerText(), /собираем список/);
      await click('stop');
      await upload(sample(basic.repeat(31)), 'second.docx');
      await idle();
      await release();
      assert.equal(await dw('name').textContent(), 'second.docx');
      assert.equal(await page.locator('.dw-row').count(), 12);
      assert.equal(await page.evaluate(() => window.probe.remaining), 0);
      assert.deepEqual(await page.evaluate(() => window.probe.pages), [12]);
      await hold('open');
      await upload(demoDocx(), 'late.docx');
      await held();
      await upload(sample(basic), 'current.docx');
      await idle();
      await release();
      assert.equal(await dw('name').textContent(), 'current.docx');
      assert.equal(await page.locator('.dw-row').count(), 1);
    }
    await click(scenario === 'interrupt' ? 'example' : 'demo');
    const sync = ['policy', 'missing', 'throws', 'silent'].includes(scenario);
    assert.equal(await page.locator('#docx').getAttribute('data-processor'), sync ? 'sync' : 'worker');
    assert.match(await dw('stats').getAttribute('aria-description'), sync ? /основном/ : /Фоновая/);
    const urls = await page.evaluate(() => window.probe.urls);
    assert.ok(urls.every(url => url.startsWith('blob:')));
    assert.equal(page.workers().length, sync ? 0 : 1);
    if (scenario === 'commitReply') {
      // Throw inside the real Worker, after the service advanced the revision.
      await page.workers()[0].evaluate(() => {
        const send = self.postMessage.bind(self);
        self.postMessage = (data, transfer) => {
          if (data.result?.revision === 1) throw new DOMException('Reply failed', 'DataCloneError');
          send(data, transfer);
        };
      });
    }
    if (scenario === 'interrupt') {
      await hold('prepare');
      await dw('all').click();
      await held();
      await click('stop');
      await release();
      assert.ok(await dw('apply').isDisabled());
      assert.ok(await dw('save').isEnabled());
      await hold('prepare');
      await dw('all').click();
      await held();
      const stale = await page.evaluate(() => window.probe.plan);
      await page.locator('#dw-filters [name=replace]').fill('z');
      await idle();
      await release();
      assert.equal(await page.locator('.dw-added').first().textContent(), 'z');
      await page.evaluate(plan => { window.probe.stale = plan; }, stale);
      await click('apply');
      assert.match(await dw('alert').innerText(), /устарел/);
      assert.ok(await dw('undo').isDisabled());
      await page.evaluate(() => { window.probe.stale = null; });
      await page.locator('#dw-filters [name=replace]').fill('τ');
      await idle();
      await click('apply');
      await hold('export');
      await dw('save').click();
      await held();
      await click('stop');
      await release();
      await idle();
      assert.equal(downloads.length, 0);
      assert.ok(await dw('undo').isEnabled());
    } else {
      await click('all');
      await click('apply');
    }
    async function checkLossAndReopen() {
      await idle();
      assert.match(await dw('alert').innerText(), /потеряна/);
      assert.ok(await dw('start').isVisible());
      assert.ok(await dw('dialog').isHidden());
      assert.ok(await dw('document').isHidden());
      assert.ok(await dw('save').isDisabled());
      assert.equal(await page.locator('#docx').getAttribute('data-processor'), null);
      assert.equal(downloads.length, 0);
      await click('demo');
      assert.equal(await page.locator('#docx').getAttribute('data-processor'), 'worker');
      assert.equal(page.workers().length, 1);
      assert.ok(await dw('undo').isDisabled());
      await click('all');
      await click('apply');
    }
    if (scenario === 'commitReply') {
      assert.equal(await page.evaluate(() => window.probe.commands.filter(type => type === 'confirm').length), 1);
      await checkLossAndReopen();
    }
    if (scenario === 'switchCrash') {
      for (const pending of [true, false]) {
        assert.ok(await dw('undo').isEnabled());
        await page.evaluate(() => { window.probe.previous = window.probe.crash; });
        if (pending) await hold('open');
        await upload(sample(basic), 'replacement.docx');
        if (pending) await held();
        else await dw('dialog').waitFor();
        await page.evaluate(() => window.probe.previous());
        if (pending) await release();
        await checkLossAndReopen();
      }
    }
    if (scenario === 'crash') {
      await hold('export');
      await dw('save').click();
      await held();
      await page.evaluate(() => window.probe.crash());
      await release();
      await idle();
      assert.match(await dw('alert').innerText(), /потеряна/);
      assert.equal(downloads.length, 0);
      await click('demo');
      assert.ok(await dw('undo').isDisabled());
      await page.evaluate(() => { window.probe.invalid = 'export'; });
      await click('save');
      assert.match(await dw('alert').innerText(), /потеряна/);
      assert.equal(downloads.length, 0);
      await click('demo');
      await click('all');
      await click('apply');
    }
    const [download] = await Promise.all([page.waitForEvent('download'), click('save')]);
    const bytes = Buffer.concat(await (await download.createReadStream()).toArray());
    assert.equal(openDocx(bytes).search({ symbol: 'τ' }).length, 4);
    assert.equal(downloads.length, 1);
    assert.deepEqual(errors, []);
    console.log(scenario, sync ? 'sync' : 'worker', 'OK');
  } finally { await context.close(); }
}

try {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  for (const scenario of ['static', 'policy', 'missing', 'throws', 'silent', 'interrupt', 'crash', 'switchCrash', 'commitReply']) {
    await check(scenario);
  }
  await check('shortcut', word);
} finally {
  server.close();
  server.closeAllConnections();
  await engine.close();
}
