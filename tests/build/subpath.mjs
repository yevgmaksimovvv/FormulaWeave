import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { browser as dist, verify } from '../../scripts/web-build.mjs';
import { parseFormula } from '../../src/core/index.js';

const site = resolve(process.argv[2] || dist);
const { files } = await verify({site});
const base = 'https://pages.invalid/FormulaWeave/';
const assets = new Map(Object.keys(files.browser).map(name => [base + name, name]));
assets.set(base, 'index.html');

function isolate() {
  window.violations = [];
  document.addEventListener('securitypolicyviolation', e => violations.push(e.effectiveDirective));
  for (const type of ['cut','copy','paste']) window.addEventListener(type, event => {
    if (event.isTrusted) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  Object.defineProperty(navigator, 'clipboard', {value:{
    writes:[],
    async writeText(text) {this.writes.push(text);},
    async write(items) {
      for (const item of items) {
        const formats = {};
        for (const type of item.types) formats[type] = await (await item.getType(type)).text();
        this.writes.push(formats);
      }
    },
  }});
}

async function check(browser, width, height) {
  const ctx = await browser.newContext({
    viewport:{width,height}, offline:true, serviceWorkers:'block', permissions:[], locale:'ru-RU',
  });
  const errors = [], seen = new Set();
  const marker = randomUUID();
  let reading = false, localFonts = 0;
  try {
    await ctx.addInitScript(isolate);
    await ctx.routeWebSocket('**/*', socket => {
      errors.push('WebSocket');
      return socket.close();
    });
    await ctx.route('**/*', async route => {
      const request = route.request();
      const name = assets.get(request.url());
      const metadata = JSON.stringify([request.url(), await request.allHeaders(), request.postData()]);
      if (!name || (reading && request.resourceType()!=='font') || request.method() !== 'GET' ||
          request.postDataBuffer() || metadata.includes(marker)) {
        errors.push('Unexpected request: ' + request.resourceType());
        return route.abort();
      }
      if (reading) localFonts++;
      seen.add(name);
      return route.fulfill({path:join(site,name)});
    });
    ctx.on('requestfailed', r => errors.push('Failed ' + r.resourceType()));
    ctx.on('weberror', e => errors.push(e.error().message));
    const page = await ctx.newPage();
    page.setDefaultTimeout(7000);
    const find = selector => page.locator(selector);
    await page.goto(base);
    await find('#editor').waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(page.url(),base);
    const policy = await find('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    const directives = policy.split(';').map(d => d.trim());
    for (const d of ["default-src 'none'", "script-src 'self'", "font-src 'self'",
      "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "object-src 'none'"]) {
      assert.ok(directives.includes(d),d);
    }
    assert.equal(await find('#word-selection, #word-insert, #word-target').count(),0);
    assert.ok(await page.evaluate(() => {
      const box = document.querySelector('#editor').getBoundingClientRect();
      return document.activeElement.id === 'editor' && box.top >= 0 && box.bottom <= innerHeight &&
        document.documentElement.scrollWidth <= innerWidth;
    }));
    assert.equal(await find('#source').inputValue(),'');
    await page.getByRole('button',{name:'Дробь',exact:true}).click();
    for (const key of ['x','Tab','2']) await page.keyboard.press(key);
    const first = '\\frac{x}{2}';
    assert.equal(await find('#source').inputValue(),first);
    await find('#copy').click();
    await page.waitForFunction(() => navigator.clipboard.writes.length);
    const writes = await page.evaluate(() => navigator.clipboard.writes);
    assert.equal(writes.length,1);
    assert.equal(writes[0]['text/plain'],'\\(' + first + '\\)');
    assert.deepEqual(parseFormula(writes[0]['text/html'],'mathml').tree,parseFormula(first,'latex').tree);
    for (const key of ['Alt+1','Backspace','3']) await page.keyboard.press(key);
    assert.equal(await find('#source').inputValue(),'\\frac{x}{3}');
    assert.equal(await find('#editor').evaluate(el => el.value),'\\frac{x}{3}');
    const families = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family);
    });
    for (const name of ['app.js','app.css','mathlive-fonts.css','golos-latin.woff2','golos-cyrillic.woff2']) {
      assert.ok(seen.has(name),name);
    }
    assert.ok([...seen].some(name => name.startsWith('fonts/KaTeX_')));
    for (const font of ['Golos','KaTeX']) assert.ok(families.some(f => f.includes(font)),font);

    await find('.ff-trigger').click();
    await find('.ff-modes button:first-child').click();
    const chooser = page.waitForEvent('filechooser');
    await find('.ff-input button').click();
    const text = '% ' + marker + '\n\\begin{equation}\nx^2 + x^2\n\\end{equation}\n';
    await page.evaluate(() => document.fonts.ready);
    reading = true;
    await (await chooser).setFiles({name:'sample.tex',mimeType:'text/plain',buffer:Buffer.from(text)});
    await find('.ff-output[aria-busy=false]').waitFor({state:'attached'});
    assert.equal(await find('.ff-source textarea').inputValue(),text);
    await find('.ff-dialog header button').click();
    await find('.ff-dialog').waitFor({state:'detached'});
    assert.equal(await find('#source').inputValue(),'\\frac{x}{3}');
    assert.deepEqual(await page.evaluate(() => window.violations),[]);
    assert.equal(ctx.pages().length,1);
    reading=false;
    await page.reload();
    await find('#editor').waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'editor');
    assert.ok(!(await find('#source').inputValue()).includes(marker));
  } finally { await ctx.close(); }
  assert.deepEqual(errors,[]);
  console.log('Offline subpath OK', width, height, 'local font requests during file preview', localFonts);
}

const browser = await chromium.launch({headless:true,args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
try {
  await check(browser,360,760);
  await check(browser,1366,768);
} finally { await browser.close(); }
