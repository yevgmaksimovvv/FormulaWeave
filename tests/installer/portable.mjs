import assert from 'node:assert/strict';
import {firstRun} from '../build/first-run.mjs';
import { isAbsolute, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { chromium } from 'playwright';
import { demoDocx } from '../../src/docx/index.js';

const folder = process.argv[2];
assert.ok(folder && isAbsolute(folder), 'Expected an absolute extracted ZIP directory');
const base = pathToFileURL(folder + sep).href;
const original = unzipSync(demoDocx());
const part = 'word/document.xml';
const xml = strFromU8(original[part]);
const split = xml.indexOf('Температуру T');
const from = '<m:den><m:r><m:t>T</m:t></m:r></m:den>';
assert.ok(split > 0);
assert.equal(xml.slice(0, split).split(from).length - 1, 4);
const edited = {
  ...original,
  [part]: strToU8(xml.slice(0, split).replaceAll(from, from.replace('T', 'τ')) + xml.slice(split)),
};

function isolate() {
  Object.defineProperty(navigator, 'clipboard', { value: undefined });
  for (const kind of ['copy', 'cut', 'paste']) window.addEventListener(kind, event => {
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  const probe = window.probe = { urls: [], commands: [] };
  window.Worker = class extends Worker {
    constructor(url, options) {
      probe.urls.push(String(url));
      super(url, options);
    }
    postMessage(data, ...args) {
      probe.commands.push(data?.command?.type);
      return super.postMessage(data, ...args);
    }
  };
}

const errors = [], workers = [], downloads = [];
const browser = await chromium.launch({ headless: true, args: [
  '--disable-background-networking', '--disable-sync', '--disable-component-update',
  '--host-resolver-rules=MAP * ~NOTFOUND',
] });
try {
  const context = await browser.newContext({
    offline: true, serviceWorkers: 'block', permissions: [], acceptDownloads: true, locale: 'ru-RU',
  });
  context.setDefaultTimeout(15000);
  await context.addInitScript(isolate);
  const local = request => request.method() === 'GET' &&
    (request.url().startsWith(base) || request.url().startsWith('blob:'));
  context.on('request', request => { if (!local(request)) errors.push('External request'); });
  await context.route('**/*', route => {
    if (local(route.request())) return route.continue();
    errors.push('Blocked request');
    return route.abort();
  });
  await context.routeWebSocket(/^wss?:/u, socket => {
    errors.push('WebSocket');
    return socket.close();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('worker', worker => workers.push(worker.url()));
  page.on('download', file => downloads.push(file));
  const dw = id => page.locator('#dw-' + id);
  async function click(id) {
    await dw(id).click();
    await page.locator('#docx[aria-busy=false]').waitFor();
    assert.equal(await page.locator('#docx').getAttribute('data-processor'), 'worker');
    assert.equal(page.workers().length, 1);
  }
  async function checkCopy(expected) {
    const [file] = await Promise.all([page.waitForEvent('download'), click('save')]);
    assert.match(file.suggestedFilename(), /\.docx$/iu);
    const bytes = Buffer.concat(await (await file.createReadStream()).toArray());
    const parts = unzipSync(new Uint8Array(bytes));
    assert.deepEqual(Object.keys(parts).sort(), Object.keys(expected).sort());
    for (const name of Object.keys(expected)) assert.deepEqual(parts[name], expected[name], name);
  }

  await page.goto(base + 'index.html');
  const shortcut = process.argv[3] === '--shortcut';
  await firstRun(page, shortcut ? 'Windows Shell Link' : 'extracted ZIP');
  const keys=async(...values)=>{for(const key of values) await page.keyboard.press(key);};
  await keys('Alt+1','Control+a','Backspace','Alt+3','Tab','Enter','x','Tab','4');
  const formula=()=>page.locator('#editor').evaluate(el=>el.value);
  assert.equal(await formula(),'\\frac{x}{4}');
  await keys('Shift+ArrowLeft','7');
  assert.equal(await formula(),'\\frac{x}{7}');
  await keys('Control+z');
  assert.equal(await formula(),'\\frac{x}{4}');
  await keys('Control+y','Shift+ArrowLeft','8');
  assert.equal(await formula(),'\\frac{x}{8}');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'editor');
  console.log('Keyboard sequence x/4, x/7, undo and second edit x/8 OK',shortcut?'shortcut':'ZIP');
  await page.locator('#navigation [aria-controls="docx"]').click();
  assert.equal(workers.length, 0);
  await click('demo');
  assert.equal(await dw('count').innerText(), 'Найдено 4 из 6 формул');
  await click('all');
  await page.locator('#dw-apply:enabled').waitFor();
  assert.equal(await dw('apply').innerText(), 'Применить 4 замены');
  for (const [kind, symbol] of [['removed', 'T'], ['added', 'τ']]) {
    assert.deepEqual(await page.locator('.dw-row .dw-' + kind).allTextContents(), Array(4).fill(symbol));
  }
  await click('apply');
  await checkCopy(edited);
  await click('undo');
  await checkCopy(original);
  await click('redo');
  await checkCopy(edited);

  const { urls, commands } = await page.evaluate(() => window.probe);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /^blob:/u);
  assert.deepEqual(workers, urls);
  const steps = ['open', 'prepare', 'confirm', 'export', 'undo', 'redo'];
  assert.deepEqual(commands.filter(type => steps.includes(type)),
    ['open', 'prepare', 'confirm', 'export', 'undo', 'export', 'redo', 'export']);
  assert.equal(downloads.length, 3);
  await context.close();
  assert.deepEqual(errors, []);
  console.log(shortcut ? 'Shortcut target OK' : 'Portable ZIP OK', 'file://, one Blob Worker, four T → τ, export/undo/redo, no external requests');
} finally {
  await browser.close();
}
