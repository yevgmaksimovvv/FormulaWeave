import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import {dirname, join, resolve, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {build} from 'esbuild';

const host = 'https://formulaweave.invalid';
const evidence = process.env.FORMULAWEAVE_EVIDENCE;
const artifacts = resolve(evidence || 'test-results');
const axe = fileURLToPath(import.meta.resolve('axe-core/axe.min.js'));

function blockClipboard() {
  for (const name of ['copy', 'cut', 'paste']) window.addEventListener(name, event => {
    if (event.isTrusted) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  Object.defineProperty(navigator, 'clipboard', {
    value:{writes:[], async writeText(text) {this.writes.push(text);}},
  });
}

export async function freshProfile(test) {
  await mkdir(artifacts, {recursive:true});
  const parent = await realpath(artifacts);
  const profile = await mkdtemp(join(parent, 'library-profile-'));
  try { await test(profile); }
  finally {
    // Remove only the new, test-owned directory once all browser processes stop.
    assert.equal(dirname(profile), parent);
    assert.equal(await realpath(profile), profile);
    await rm(profile, {recursive:true, maxRetries:3});
  }
}

export async function run(profile, test, {virtual = false, init, viewport = {width:1149,height:800}, forcedColors = 'none'} = {}) {
  const dist = resolve(virtual ? 'word/.cache/build/web' : 'dist');
  // A test-only binding is injected into the in-memory host fixture. File
  // mode below always runs the unmodified dist output, without any binding.
  const fixture = virtual && (await build({
    stdin:{contents:"import {editor} from './src/word/app.js'; window.testEditor = editor;", resolveDir:process.cwd()},
    bundle:true, write:false, format:'iife', target:'es2022',
  })).outputFiles[0].text;
  const ctx = await chromium.launchPersistentContext(profile, {
    headless:true, offline:true, locale:'ru-RU', serviceWorkers:'block', permissions:[],
    viewport, forcedColors, args:['--disable-background-networking'],
  });
  const errors = [];
  try {
    await ctx.addInitScript(blockClipboard);
    await ctx.addInitScript({path:axe});
    if (init) await ctx.addInitScript(init);
    await ctx.route('**/*', route => {
      const url = new URL(route.request().url());
      const local = virtual ? url.origin === host : url.protocol === 'file:';
      const path = local && (virtual ? resolve(dist, decodeURIComponent(url.pathname.slice(1))) : fileURLToPath(url));
      if (!path || !path.startsWith(dist + sep)) {
        errors.push('Неожиданный запрос ' + url.href);
        return route.abort();
      }
      if (!virtual) return route.continue();
      if (path === join(dist, 'app.js')) return route.fulfill({contentType:'text/javascript', body:fixture});
      return route.fulfill({path});
    });
    async function open() {
      const page = await ctx.newPage();
      page.setDefaultTimeout(6000);
      page.on('pageerror', error => errors.push(error.message));
      page.on('requestfailed', request => errors.push(request.url()));
      page.on('console', message => {
        if (['error','warning'].includes(message.type())) errors.push(message.text());
      });
      await page.goto(virtual ? host + '/index.html' : pathToFileURL(join(dist, 'index.html')).href);
      await page.locator('.fw-info p').filter({hasText:/профил|недоступно/}).waitFor({state:'attached'});
      await page.evaluate(() => document.fonts.ready);
      return controls(page);
    }
    await test(await open(), open);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
}

function controls(page) {
  const find = selector => page.locator(selector);
  const click = selector => find(selector).click();
  const press = async (...keys) => {for (const key of keys) await page.keyboard.press(key);};
  const source = () => find('#source').inputValue();
  const endDialog = () => find('.fw-dialog').waitFor({state:'hidden'});
  async function save(name) {
    await click('.fw-save');
    await find('.fw-name input').fill(name);
    await press('Enter');
    await endDialog();
  }
  async function confirm() {
    await click('.fw-dialog-actions .primary');
    await endDialog();
  }
  async function upload(text) {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button',{name:'Перенести библиотеку',exact:true}).click();
    await (await chooser).setFiles({
      name:'backup.json', mimeType:'application/json', buffer:Buffer.from(text),
    });
  }
  async function download() {
    const pending = page.waitForEvent('download');
    await page.getByRole('button',{name:'Создать резервную копию',exact:true}).click();
    const download = await pending;
    assert.match(download.suggestedFilename(), /^FormulaWeave-library-\d{4}-\d\d-\d\d\.json$/);
    return readFile(await download.path(), 'utf8');
  }
  async function audit(name) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const issues = await page.evaluate(async () => {
      const result = await window.axe.run(document, {preload:false, runOnly:{type:'tag', values:[
        'wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice',
      ]}});
      return result.violations.map(v => [v.id, v.nodes.map(n => [n.target, n.failureSummary])]);
    });
    if (evidence) await page.screenshot({path:join(artifacts, name + '.png'), fullPage:true});
    assert.deepEqual(issues, [], name);
  }
  async function widths() {
    for (const width of [320,360,420,561,610,611,740,768,861,900,901,951,1149]) {
      await page.setViewportSize({width, height:800});
      assert.deepEqual(await page.evaluate(() => {
        const panel = document.querySelector('#workspace > :not([hidden])');
        return [...panel.querySelectorAll('button,input')].filter(el => el.offsetWidth &&
          (el.getBoundingClientRect().left < 0 || el.getBoundingClientRect().right > innerWidth + .5))
          .map(el => el.id || el.textContent);
      }), [], 'Переполнение при ширине ' + width);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
  }
  return {
    page, find, click, press, source, save, confirm, download, upload, audit, widths,
    library:() => click('[aria-controls="library"]'),
    edit:() => click('[aria-controls="editorPanel"]'),
    names:() => find('.fw-item h2').allTextContents(),
    insert:() => find('.fw-insert').first().click(),
    message:pattern => find('#notification').filter({hasText:pattern}).waitFor(),
    set:text => find('#source').fill(text),
  };
}
