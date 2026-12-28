import { chromium } from 'playwright';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { environment, version, stats, save } from './common.mjs';
import { xml, checkCopy } from './check.mjs';

if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.env.GITHUB_ACTIONS!=='true' || !process.argv[2])
  throw Error('Requires GitHub-hosted CI and the extracted kit directory');
const kit = resolve(process.argv[2]);
const routes = ['MathLive','FormulaWeave'];
const options = {viewport:{width:1366,height:768},deviceScaleFactor:1,locale:'ru-RU',
  offline:true,serviceWorkers:'block',permissions:[]};
const trials = [], summary = {};
const data = {environment:environment(),options,trials,summary,
  clipboard:'mock writeText',receiver:'XML document model on disk',units:'automation ms'};
data.environment.playwright = version('../node_modules/playwright');
data.environment.sha256 = Object.fromEntries(['index.html','app.js','app.css'].map(name =>
  [name,createHash('sha256').update(readFileSync(join(kit,name))).digest('hex')]));

function instrument() {
  const keys = [], writes = [];
  window.capture = {keys,writes};
  Object.defineProperty(navigator,'clipboard',{value:{
    async writeText(text) { writes.push(text); }
  }});
  for (const name of ['copy','cut','paste']) window.addEventListener(name,e => {
    e.preventDefault();
    e.stopImmediatePropagation();
  },true);
  window.addEventListener('keydown',e => {
    if (e.isTrusted) keys.push({key:e.key,ms:performance.now(),
      field:e.composedPath().some(el => el.tagName === 'MATH-FIELD')});
  },true);
  window.addEventListener('keyup',e => {
    if (e.isTrusted && keys.at(-1)?.key === e.key) keys.at(-1).up = performance.now();
  },true);
}

function insist(ok,message) {
  if (!ok) throw Error(message);
}

// Compare the original markup to the expected tree for this exact edit.
function verify(source,digit) {
  const root = xml(source);
  const numbers = Array.from(root.getElementsByTagNameNS('*','mn'));
  insist(numbers.length === 2 && numbers[1].textContent === digit,'Wrong numeric tokens');
  const result = checkCopy(source,digit);
  insist(result.correct,'Wrong MathML structure');
  return result.standalone;
}

const now = () => performance.now();
const dir = mkdtempSync(join(tmpdir(),'paired-web-'));
async function run(browser,route,round) {
  const plain = route === routes[0];
  const ms = {}, errors = [], documents = [];
  const t = {route,round,ms,errors,documents};
  let ctx,page,step = 'prepare';
  const fault = message => errors.push({step,message:message.split('\n')[0]});
  try {
    ctx = await browser.newContext(options);
    await ctx.addInitScript(instrument);
    page = await ctx.newPage();
    page.setDefaultTimeout(4000);
    page.on('pageerror',e => fault(e.message));
    page.on('console',m => { if (m.type() === 'error') fault(m.text()); });
    page.on('requestfailed',() => fault('Failed request'));
    page.on('request',r => { if (/^(https?|wss?):/i.test(r.url())) fault('Network requested'); });
    const start = now();
    await page.goto(plain ? new URL('field.html',import.meta.url).href :
      pathToFileURL(join(kit,'index.html')).href);
    await page.waitForFunction(() => !!customElements.get('math-field') && !!document.querySelector('math-field'));
    await page.evaluate(() => document.fonts.ready);
    if (plain) await page.locator('math-field').click({position:{x:40,y:40}});
    await page.waitForFunction(() => document.activeElement?.tagName === 'MATH-FIELD' &&
      document.activeElement.shadowRoot?.activeElement?.matches('[part~="keyboard-sink"]'));
    insist(await page.evaluate(() => !document.querySelector('math-field').value &&
      (document.querySelector('#target')?.value ?? 'word') === 'word'),'Unexpected initial state');
    ms.prepare = now()-start;
    const kb = page.keyboard;
    async function visible(digit) {
      // Two animation callbacks approximate a paint opportunity, not physical display latency.
      const state = await page.evaluate(async digit => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const field = document.querySelector('math-field');
        const content = field.shadowRoot.querySelector('[part~="content"]');
        const keys = window.capture.keys;
        return {latex:field.value,visible:!!content?.getClientRects().length &&
          content.textContent.includes(digit),input:keys.at(-1)?.up-keys[0]?.ms,
          frame:performance.now()-keys.at(-1)?.ms};
      },digit);
      insist(state.visible && state.latex === '\\frac{\\sqrt{x+1}}{y-'+digit+'}','Wrong rendered expression');
      return state;
    }
    step = 'input';
    await kb.type('sqrtx+1');
    await kb.press('ArrowRight');
    await kb.type('/y-2');
    const first = await visible('2');
    insist(Number.isFinite(first.input),'Missing key timing');
    ms.input = first.input;
    ms.lastKeyToFrame = first.frame;
    ms.firstVisible = now()-start;
    const file = join(dir,route+'-'+round+'.xml');
    for (const digit of ['3','4']) {
      const suffix = digit === '3' ? '' : 'Again';
      step = suffix ? 'reedit' : 'edit';
      let before = now();
      await kb.press('Backspace');
      await kb.type(digit);
      await visible(digit);
      ms[step] = now()-before;
      step = 'copy'+suffix;
      before = now();
      if (plain) {
        t.command = 'MathLive menu';
        await page.locator('[part~="menu-toggle"]').click();
        await page.getByRole('menuitem',{name:/^(Copy|Копировать)$/u}).click();
        await page.getByRole('menuitem',{name:/MathML/u}).click();
      } else {
        t.command = await page.locator('#copyAs').count() ? '#copyAs' : '#copy';
        await page.locator(t.command).click();
      }
      const count = documents.length+1;
      await page.waitForFunction(n => window.capture.writes.length >= n,count);
      const writes = await page.evaluate(() => window.capture.writes);
      ms[step] = now()-before;
      insist(writes.length === count,'Unexpected write count');
      const raw = writes.at(-1);
      const standalone = verify(raw,digit);
      step = 'insert'+suffix;
      before = now();
      const receiver = xml('<document/>');
      const math = xml(standalone ? raw : '<math xmlns="http://www.w3.org/1998/Math/MathML">'+raw+'</math>');
      receiver.appendChild(receiver.ownerDocument.importNode(math,true));
      ms[step] = now()-before;
      verify(receiver.firstChild.toString(),digit);
      step = 'save'+suffix;
      before = now();
      const serialized = receiver.toString();
      writeFileSync(file,serialized);
      ms[step] = now()-before;
      step = 'reopen'+suffix;
      before = now();
      const saved = readFileSync(file,'utf8');
      const reopened = xml(saved);
      ms[step] = now()-before;
      insist(saved === serialized && reopened.childNodes.length === 1,'Changed document');
      insist(verify(reopened.firstChild.toString(),digit),'Missing MathML envelope');
      documents.push({digit,standalone,saved});
    }
    ms.total = now()-start;
    step = 'audit';
    const {keys,writes} = await page.evaluate(() => window.capture);
    insist(keys.every(k => k.field) && keys.map(k => k.key).join('|') ===
      [...'sqrtx+1','ArrowRight',...'/y-2','Backspace','3','Backspace','4'].join('|') &&
      writes.length === 2,'Unexpected input or output');
  } catch (e) { fault(e.message); }
  finally {
    if (page) t.capture = await page.evaluate(() => window.capture).catch(() => null);
    if (ctx) await ctx.close().catch(e => fault(e.message));
  }
  t.ok = !errors.length && documents.length === 2;
  if (!t.ok) console.log('Transfer failed',round,route,JSON.stringify(errors));
  return t;
}

const browser = await chromium.launch({headless:true});
try {
  data.environment.chromium = browser.version();
  for (let i=0;i<20;i++) {
    for (const route of i%2 ? [...routes].reverse() : routes)
      trials.push(await run(browser,route,i+1));
  }
} finally {
  await browser.close();
}
const metrics = ['prepare','input','lastKeyToFrame','firstVisible','edit','copy','insert','save',
  'reopen','reedit','copyAgain','insertAgain','saveAgain','reopenAgain','total'];
const table = samples => Object.fromEntries(metrics.map(key => {
  const values = samples.map(s => s[key]);
  return [key,{...stats(values,{signed:true}),min:values.length ? Math.min(...values) : null,
    max:values.length ? Math.max(...values) : null}];
}));
const groups = routes.map(route => trials.filter(t => t.route === route));
for (const group of groups) {
  const passed = group.filter(t => t.ok);
  summary[group[0].route] = {attempts:group.length,successes:passed.length,
    failures:group.length-passed.length,ms:table(passed.map(t => t.ms))};
}
const deltas = [];
groups[0].forEach((a,i) => {
  const b = groups[1][i];
  if (a.ok && b.ok) deltas.push(Object.fromEntries(metrics.map(k => [k,b.ms[k]-a.ms[k]])));
});
summary.FormulaWeaveMinusMathLive = {pairs:20,excluded:20-deltas.length,ms:table(deltas)};
// Only synthetic timings, order and success status belong in the permanent log.
for (const {route,round,command,ok,ms} of trials)
  console.log('Paired attempt',JSON.stringify({route,round,command,ok,ms}));
save(process.argv[3] ?? 'paired-web.json',JSON.stringify(data,null,2)+'\n');
console.log('Paired environment',JSON.stringify(data.environment));
for (const [label,group] of Object.entries(summary)) console.log('Paired result',label,JSON.stringify(group));
if (trials.some(t => !t.ok)) process.exitCode = 1;
