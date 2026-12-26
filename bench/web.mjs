import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { environment, options, report, rotate, version } from './common.mjs';
import { assess, routes, summarize } from './flow.mjs';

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
    const signal = {key:e.key,ms:performance.now()};
    events.push(signal);
    requestAnimationFrame(() => { signal.frameMs = performance.now() - signal.ms; });
  },true);
  window.addEventListener('click',e => {
    if (e.isTrusted) events.push({click:e.composedPath().find(node => node.id)?.id || e.target.tagName,
      ms:performance.now()});
  },true);
}

async function checkpoint(page,step) {
  await page.evaluate(async step => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const field = document.querySelector('math-field');
    const copy = document.querySelector('#copy');
    const {events,marks} = window.trial;
    marks[step] = {ms:performance.now(),latex:field.value,count:events.length,
      focus:document.activeElement === field && !!field.shadowRoot.activeElement,
      canCopy:copy ? !copy.disabled : null,size:getComputedStyle(field).fontSize};
  },step);
}

async function run(browser,route,round) {
  const plain = route === 'MathLive';
  const ctx = await browser.newContext(context);
  const errors = [];
  let trace = {events:[],marks:{},writes:[]};
  try {
    await ctx.addInitScript(instruments);
    const page = await ctx.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror',error => errors.push(error.message));
    page.on('console',message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('requestfailed',request => errors.push('Failed request: ' + request.failure()?.errorText));
    page.on('request',request => {
      if (/^(https?|wss?):/i.test(request.url())) errors.push('Network requested');
    });
    try {
      await page.goto(new URL(plain ? 'field.html' : '../dist/index.html',import.meta.url).href);
      await page.waitForFunction(() => !!customElements.get('math-field') && !!document.querySelector('math-field'));
      await page.evaluate(() => document.fonts.ready);
      if (plain) await page.locator('math-field').click({position:{x:40,y:40}});
      await page.waitForFunction(() => document.activeElement?.tagName === 'MATH-FIELD' &&
        !!document.activeElement.shadowRoot?.activeElement);
      await checkpoint(page,'ready');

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
      await checkpoint(page,'first');
      await keyboard.press('Backspace');
      await keyboard.type('3');
      await checkpoint(page,'edited');

      if (plain) {
        await page.locator('[part~="menu-toggle"]').click();
        await page.getByRole('menuitem',{name:/^(Copy|Копировать)$/u}).click();
        await page.getByRole('menuitem',{name:/MathML/u}).click();
      } else {
        await page.locator('#copy').click();
      }
      await page.waitForFunction(() => window.trial.writes.length > 0);
      await checkpoint(page,'copy');
      await keyboard.press('Backspace');
      await keyboard.type('4');
      await checkpoint(page,'reedit');
    } finally {
      trace = await page.evaluate(() => window.trial) ?? trace;
    }
  } catch (error) {
    errors.push(error.message.split('\n')[0]);
  } finally {
    await ctx.close();
  }
  return assess({route,round,errors,...trace});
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
report(data,args.out);
if (data.trials.some(t => !t.ok)) process.exitCode = 1;
