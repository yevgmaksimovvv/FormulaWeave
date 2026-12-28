import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { environment, options, report, rotate, version } from './common.mjs';
import { assess, paired, routes, summarize } from './flow.mjs';

const args = options(30);
const context = {viewport:{width:1366,height:768},deviceScaleFactor:1,locale:'ru-RU',
  offline:true,serviceWorkers:'block',permissions:[]};
const data = {environment:environment(),context,runs:args.runs,summary:{},trials:[]};
data.environment.playwright = version('../node_modules/playwright');
data.environment.sha256 = Object.fromEntries(['index.html','app.css','app.js'].map(file => [
  file,createHash('sha256').update(readFileSync(new URL('../dist/'+file,import.meta.url))).digest('hex'),
]));

function instruments() {
  const events = [], writes = [], marks = {};
  window.trial = {events,writes,marks};
  for (const name of ['copy','cut','paste']) {
    window.addEventListener(name,e => {
      if (e.isTrusted) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },true);
  }
  Object.defineProperty(navigator,'clipboard',{value:{async writeText(text) { writes.push(text); }}});
  window.addEventListener('keydown',e => {
    if (!e.isTrusted || ['Control','Meta','Alt','Shift'].includes(e.key)) return;
    const signal = {key:e.key,ms:performance.now(),inField:e.composedPath().some(el => el.tagName === 'MATH-FIELD')};
    events.push(signal);
    requestAnimationFrame(() => { signal.frameMs = performance.now() - signal.ms; });
  },true);
  window.addEventListener('click',e => {
    if (!e.isTrusted) return;
    const ms = performance.now(), path = e.composedPath();
    const click = path.find(node => node.id)?.id || e.target.tagName;
    const item = path.find(node => node.getAttribute?.('role') === 'menuitem');
    const button = path.find(node => node.tagName === 'BUTTON');
    let control = 'other';
    if (item) {
      const label = item.innerText.trim();
      if (/^(Copy|Копировать)$/u.test(label)) control = 'menu-copy';
      if (/^(Copy as|Копировать как) MathML$/u.test(label)) control = 'menu-mathml';
    } else if (button) control = button.id || button.title;
    else if (path.some(node => node.part?.contains('menu-toggle'))) control = 'menu-toggle';
    else if (path.some(node => node.part?.contains('content'))) control = 'field';
    events.push({click,control,ms});
  },true);
}

async function checkpoint(page,step) {
  return page.evaluate(async step => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const field = document.querySelector('math-field');
    const copy = document.querySelector('#copyAs');
    const {events,marks} = window.trial;
    marks[step] = {ms:performance.now(),latex:field.value,count:events.length,writeCount:window.trial.writes.length,
      target:document.querySelector('#target')?.value ?? null,
      focus:document.activeElement === field && !!field.shadowRoot.activeElement?.matches('[part~="keyboard-sink"]'),
      canCopy:copy ? !copy.disabled : null,size:getComputedStyle(field).fontSize};
    return window.trial;
  },step);
}

async function run(browser,route,round) {
  const plain = route === 'MathLive';
  let ctx;
  const faults = [];
  let step = 'ready';
  const fault = message => faults.push({step,message});
  let trace = {events:[],marks:{},writes:[]};
  try {
    ctx = await browser.newContext(context);
    await ctx.addInitScript(instruments);
    const page = await ctx.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror',error => fault(error.message));
    page.on('console',message => {
      if (message.type() === 'error') fault(message.text());
    });
    page.on('requestfailed',request => fault('Failed request: ' + request.failure()?.errorText));
    page.on('request',request => {
      if (/^(https?|wss?):/i.test(request.url())) fault('Network requested');
    });
    try {
      await page.goto(new URL(plain ? 'field.html' : '../dist/index.html',import.meta.url).href);
      await page.waitForFunction(() => !!customElements.get('math-field') && !!document.querySelector('math-field'));
      await page.evaluate(() => document.fonts.ready);
      if (plain) await page.locator('math-field').click({position:{x:40,y:40}});
      await page.waitForFunction(() => document.activeElement?.tagName === 'MATH-FIELD' &&
        !!document.activeElement.shadowRoot?.activeElement?.matches('[part~="keyboard-sink"]'));
      trace = await checkpoint(page,step);

      step = 'first';
      const keyboard = page.keyboard;
      if (route === 'Palette') {
        for (const name of ['Дробь','Корень']) await page.getByRole('button',{name,exact:true}).click();
        await keyboard.type('x+1');
        await keyboard.press('Tab');
        await keyboard.type('y-2');
      } else {
        await keyboard.type('sqrtx+1');
        await keyboard.press('ArrowRight');
        await keyboard.type('/y-2');
      }
      trace = await checkpoint(page,step);
      step = 'edited';
      await keyboard.press('Backspace');
      await keyboard.type('3');
      trace = await checkpoint(page,step);

      step = 'copy';
      if (plain) {
        await page.locator('[part~="menu-toggle"]').click();
        await page.getByRole('menuitem',{name:/^(Copy|Копировать)$/u}).click();
        await page.getByRole('menuitem',{name:/MathML/u}).click();
      } else {
        await page.locator('#copyAs').click();
      }
      await page.waitForFunction(() => window.trial.writes.length > 0);
      trace = await checkpoint(page,step);
      step = 'reedit';
      await keyboard.press('Backspace');
      await keyboard.type('4');
      trace = await checkpoint(page,step);
    } finally {
      const final = await page.evaluate(() => window.trial).catch(() => null);
      if (final?.marks && Object.keys(final.marks).length >= Object.keys(trace.marks).length) trace = final;
    }
  } catch (error) {
    fault(error.message.split('\n')[0]);
  } finally {
    if (ctx) await ctx.close().catch(error => fault(error.message.split('\n')[0]));
  }
  return assess({route,round,errors:[],faults,...trace});
}

const browser = await chromium.launch({headless:true});
try {
  data.environment.chromium = browser.version();
  for (let i=0; i<args.runs; i++) {
    for (const route of rotate(routes,i)) data.trials.push(await run(browser,route,i+1));
  }
} finally {
  await browser.close();
}
for (const route of routes) data.summary[route] = summarize(data.trials.filter(t => t.route === route));
data.paired = paired(data.trials);
report(data,args.out);
if (data.trials.some(t => !t.ok)) process.exitCode = 1;
