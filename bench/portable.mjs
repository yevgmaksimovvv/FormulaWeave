// Optional functional checks of the local distribution. No benchmark timers.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { demoDocx } from '../src/docx/index.js';
import { checkCopy } from './check.mjs';
import { save, version } from './common.mjs';
import { sha256 } from './docx.mjs';

const {values:args} = parseArgs({options:{
  web:{type:'string',default:'dist'},run:{type:'string',default:'check'},
  engines:{type:'string',default:'firefox,webkit'},sha256:{type:'string'},memory:{type:'boolean'},
}});
const engines = args.engines.split(',');
if (!/^[a-zA-Z0-9_-]+$/u.test(args.run) || new Set(engines).size !== engines.length ||
    engines.some(id => !['firefox','webkit','chromium'].includes(id))) throw Error('Invalid run or engine list');
const entry = pathToFileURL(resolve(args.web,'index.html')).href;
const app = sha256(await readFile(resolve(args.web,'app.js')));
if (args.sha256 && app !== args.sha256.toLowerCase()) throw Error('Unexpected app.js SHA-256');
const base = fileURLToPath(new URL('.local/',import.meta.url));
await mkdir(base,{recursive:true});
const output = join(base,'portable-'+args.run);
await mkdir(output);
const state = await mkdtemp(join(output,'state-'));
for (const key of ['TEMP','TMP','TMPDIR']) process.env[key] = state;
const pw = await import('playwright');
const data = {app,playwright:version('../node_modules/playwright'),memory:!!args.memory,records:[]};

function intercept(memory) {
  window.capture = {writes:[],keys:[],clicks:0};
  for (const kind of ['copy','cut','paste']) window.addEventListener(kind,e => {
    if (e.isTrusted) { e.preventDefault(); e.stopImmediatePropagation(); }
  },true);
  Object.defineProperty(navigator,'clipboard',{value:{async writeText(text) { window.capture.writes.push(text); }}});
  if (memory) Object.defineProperty(window,'indexedDB',{value:undefined});
  window.addEventListener('keydown',e => { if (e.isTrusted) window.capture.keys.push(e.key); },true);
  window.addEventListener('click',e => { if (e.isTrusted) window.capture.clicks++; },true);
}

async function download(page,button) {
  const [file] = await Promise.all([page.waitForEvent('download'),button.click()]);
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function formula(page,row) {
  const visual = row.route === 'visual', keyboard = page.keyboard;
  const source = async () => (await page.locator('#source').inputValue()).replaceAll(' ','');
  const expected = digit => '\\frac{\\sqrt{x+1}}{y-' + digit + '}';
  if (visual) {
    for (const name of ['Дробь','Корень']) await page.getByRole('button',{name,exact:true}).click();
    await keyboard.type('x+1');
    await keyboard.press('Tab');
    await keyboard.type('y-2');
  } else {
    await keyboard.type('sqrtx+1');
    await keyboard.press('ArrowRight');
    await keyboard.type('/y-2');
  }
  assert.equal(await source(),expected(2));
  const {keys,clicks} = await page.evaluate(() => window.capture);
  row.events = keys.length + clicks;
  assert.equal(clicks,visual ? 2 : 0);
  assert.deepEqual(keys,visual ? [...'x+1','Tab',...'y-2'] : [...'sqrtx+1','ArrowRight',...'/y-2']);
  row.steps.push('formula');
  await keyboard.press('Backspace');
  const partial = await source();
  assert.notEqual(partial,expected(3));
  await keyboard.type('3');
  assert.equal(await source(),expected(3));
  await keyboard.press('Control+z');
  assert.equal(await source(),partial);
  await keyboard.press('Control+y');
  assert.equal(await source(),expected(3));
  row.steps.push('undo-redo');
  await page.locator('#copyAs').click();
  const writes = await page.evaluate(() => window.capture.writes);
  assert.equal(writes.length,1);
  assert.deepEqual(checkCopy(writes[0]),{standalone:true,correct:true});
  row.steps.push('mathml');
}

async function documentCheck(page,row) {
  const find = id => page.locator('#dw-'+id);
  await page.locator('#navigation [aria-controls="docx"]').click();
  await find('demo').click();
  await find('document').waitFor();
  await page.locator('#docx:not([aria-busy=true])').waitFor();
  assert.equal(await find('count').innerText(),'Найдено 4 из 6 формул');
  await find('all').focus();
  await page.keyboard.press('Space');
  await page.locator('#dw-apply:enabled').waitFor();
  assert.equal(await find('apply').innerText(),'Применить 4 замены');
  for (const kind of ['added','removed']) assert.equal(await page.locator('.dw-row .dw-'+kind).count(),4);
  row.steps.push('preview');
  await find('apply').click();
  await page.waitForFunction(() => document.activeElement.id === 'dw-save');
  await page.keyboard.press('Control+z');
  const expected = unzipSync(demoDocx());
  assert.deepEqual(unzipSync(await download(page,find('save'))),expected);
  row.steps.push('undo');
  await find('redo').focus();
  await page.keyboard.press('Control+y');
  const copy = await download(page,find('save'));
  const part = 'word/document.xml', xml = strFromU8(expected[part]);
  const split = xml.indexOf('Температуру T');
  const from = '<m:den><m:r><m:t>T</m:t></m:r></m:den>';
  assert.ok(split > 0);
  assert.equal(xml.slice(0,split).split(from).length,5);
  expected[part] = strToU8(xml.slice(0,split).replaceAll(from,from.replace('T','τ')) + xml.slice(split));
  assert.deepEqual(unzipSync(copy),expected);
  row.output = sha256(copy);
  row.steps.push('four-denominators');
}

async function run(id,route,width) {
  const row = {id,route,steps:[],requests:0,errors:0,ok:false};
  data.records.push(row);
  const home = join(state,id+'-'+route);
  await mkdir(home);
  const env = {...process.env,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,
    XDG_CACHE_HOME:home,XDG_CONFIG_HOME:home,XDG_DATA_HOME:home};
  let ctx;
  async function open() {
    ctx = await pw[id].launchPersistentContext(join(home,'profile'),{
      headless:true,offline:true,serviceWorkers:'block',permissions:[],env,locale:'ru-RU',
      acceptDownloads:true,downloadsPath:join(home,'downloads'),viewport:{width,height:784},timeout:20000,
    });
    row.version = ctx.browser()?.version();
    ctx.setDefaultTimeout(6000);
    ctx.on('request',request => { if (/^https?:/u.test(request.url())) row.requests++; });
    await ctx.route(/^https?:/u,request => request.abort());
    await ctx.routeWebSocket(/^wss?:/u,ws => { row.requests++; return ws.close(); });
    await ctx.addInitScript(intercept,!!args.memory);
    const page = ctx.pages()[0] ?? await ctx.newPage();
    page.on('pageerror',() => row.errors++);
    page.on('console',message => { if (message.type() === 'error') row.errors++; });
    await page.goto(entry);
    await page.locator('math-field').waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('#source').inputValue(),'');
    assert.ok(await page.locator('#copyAs').isDisabled());
    await fits(page);
    row.steps.push('ready');
    return page;
  }
  async function fits(page) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1));
  }
  async function storage(page) {
    const status = page.locator('.fw-info p').first();
    await status.filter({hasText:/в этом профиле|недоступно|до закрытия/u}).waitFor({state:'attached'});
    return (await status.textContent()).includes('Хранится в этом профиле.');
  }
  try {
    let page = await open();
    if (route === 'save') {
      const persistent = await storage(page);
      const name = 'Контрольный образец 127', formula = 'x+127';
      const library = '[aria-controls="library"]';
      assert.equal(await page.locator('.fw-item').count(),0);
      await page.locator('#source').fill(formula);
      await page.locator('.fw-save').click();
      await page.locator('.fw-name input').fill(name);
      await page.keyboard.press('Enter');
      await page.locator('.fw-dialog').waitFor({state:'hidden'});
      await page.locator(library).click();
      await page.locator('.fw-item h2').waitFor();
      assert.deepEqual(await page.locator('.fw-item h2').allTextContents(),[name]);
      row.steps.push('saved');
      const backup = await download(page,page.getByRole('button',{name:'Создать резервную копию',exact:true}));
      const {items,checksum,...header} = JSON.parse(strFromU8(backup));
      assert.deepEqual(header,{application:'FormulaWeave',version:1});
      assert.equal(items.length,1);
      assert.equal(items[0].name,name);
      assert.equal(items[0].source,formula);
      assert.equal(checksum,sha256(JSON.stringify({...header,items})));
      row.backupSHA = sha256(backup);
      row.steps.push('backup');
      await ctx.close();
      ctx = null;
      page = await open();
      const reopened = await storage(page);
      await page.locator(library).click();
      const names = await page.locator('.fw-item h2').allTextContents();
      row.storage = persistent && reopened ? 'profile' : 'temporary';
      row.restored = names.length === 1 && names[0] === name;
      if (row.storage === 'temporary') row.failure = 'storage-unavailable';
      else if (args.memory) row.failure = 'storage-simulation-failed';
      else if (!row.restored) row.failure = 'not-restored';
      if (row.failure) return;
      await page.locator('.fw-insert').click();
      assert.equal((await page.locator('#source').inputValue()).replaceAll(' ',''),formula);
      row.steps.push('reopened');
    } else if (route === 'docx') await documentCheck(page,row);
    else await formula(page,row);
    await fits(page);
    row.ok = true;
  } catch (error) {
    row.failure ??= error.name === 'TimeoutError' ? 'timeout' : error.code === 'ERR_ASSERTION' ? 'check' : 'runtime';
  } finally {
    if (ctx) await ctx.close().catch(() => { row.errors++; });
    if (row.requests || row.errors) row.ok = false;
  }
}

try {
  for (const id of engines) {
    if (!args.memory) {
      await run(id,'type',1024);
      await run(id,'visual',360);
      await run(id,'docx',360);
    }
    await run(id,'save',780);
  }
  data.passed = data.records.filter(row => row.ok).length;
  save(join(output,'runs.json'),JSON.stringify(data,null,2)+'\n');
  console.log(JSON.stringify(data));
  if (data.passed !== data.records.length) process.exitCode = 1;
} finally {
  if (dirname(await realpath(state)) !== await realpath(output)) throw Error('Unexpected temporary directory');
  await rm(state,{recursive:true,maxRetries:3});
}
