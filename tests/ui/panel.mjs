import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const axe = await readFile(new URL(import.meta.resolve('axe-core/axe.min.js')), 'utf8');
export const dom = 'src/ui/formula-panel.ts';

export async function buildPanel(name, entry, plugins = []) {
  const folder = resolve('.cache', 'panel-' + name);
  await mkdir(folder, {recursive:true});
  await copyFile('tests/ui/panel.html', join(folder, 'index.html'));
  const {metafile} = await build({
    stdin:{resolveDir:process.cwd(), contents:`
      import {start} from './tests/ui/panel-fixture.js';
      import {mountPanel} from './${entry}';
      start(mountPanel);
    `},
    outfile:join(folder, 'panel.js'), plugins, platform:'browser', format:'iife', target:'es2022',
    bundle:true, minify:true, legalComments:'eof', metafile:true,
  });
  const [script] = Object.values(metafile.outputs);
  assert.deepEqual(script.imports, []);
  return {folder, bytes:script.bytes};
}

export function launch() {
  return chromium.launch({headless:true, args:[
    '--disable-background-networking', '--disable-sync', '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND',
  ]});
}

function isolate() {
  Object.defineProperty(navigator, 'clipboard', {value:undefined});
  for (const type of ['cut','copy','paste']) window.addEventListener(type, event => {
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  window.addEventListener('keydown', () => { window.firstKey = performance.now(); }, {once:true, capture:true});
}

export async function runPanel(browser, {folder}, audit = false) {
  const context = await browser.newContext({
    offline:true, serviceWorkers:'block', permissions:[], locale:'ru-RU', viewport:{width:320,height:560},
  });
  const errors = [];
  try {
    await context.addInitScript(isolate);
    const base = pathToFileURL(folder + sep).href;
    const dist = pathToFileURL(resolve('dist') + sep).href;
    await context.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith(base) || url.startsWith(dist)) return route.continue();
      errors.push(url);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('requestfailed', r => errors.push(r.url()));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(base + 'index.html');
    await page.keyboard.press('x');
    const timings = await page.evaluate(async () => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const end = performance.now();
      if (probe.original.value !== 'x' || document.querySelector('pre').textContent !== 'x') throw Error('First input');
      return {openMs:end, keyMs:end - window.firstKey};
    });
    assert.ok(timings.openMs >= timings.keyMs && timings.keyMs > 0);
    const checks = await scenario(page, audit ? folder : null);
    assert.deepEqual(errors, []);
    return {timings,checks};
  } finally { await context.close(); }
}

async function scenario(page, evidence) {
  const checks = {};
  const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
  const focused = selector => page.evaluate(s => {
    const active = document.activeElement;
    if (!active.matches(s)) return false;
    const field = active.matches('math-field');
    if (field && !active.shadowRoot.activeElement?.matches('[part~="keyboard-sink"]')) return false;
    return getComputedStyle(field ? active.parentElement : active).outlineStyle === 'solid';
  }, selector);
  const position = () => page.evaluate(() => {
    const field = document.querySelector('math-field');
    if (field !== probe.original) throw Error('Field replaced');
    return [probe.revision(),field.value,field.position,field.getValue(field.selection,'latex')];
  });
  async function inspect(name) {
    if (!evidence) return;
    await page.screenshot({path:join(evidence, name + '.png')});
    const result = await page.evaluate(async () => {
      const report = await axe.run(document, {preload:false, runOnly:{type:'tag', values:[
        'wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice',
      ]}});
      return {
        violations:report.violations.map(v => [v.id,v.nodes.map(n => [n.target,n.failureSummary])]),
        incomplete:report.incomplete.map(v => v.id), passed:report.passes.length,
        overflow:document.documentElement.scrollWidth > innerWidth,
        layout:[...document.querySelectorAll('#field,#warning,select,pre,button,dialog')].map(element => {
          const {x,y,width,height} = element.getBoundingClientRect();
          return [x,y,width,height].map(Math.round);
        }),
      };
    });
    assert.deepEqual(result.violations, []);
    assert.equal(result.overflow, false);
    checks[name] = result;
  }

  await press('^');
  assert.ok(await focused('math-field'));
  assert.equal(await page.getByRole('alert').innerText(), 'Заполните верхний индекс.');
  assert.equal(await page.locator('pre').innerText(), 'Нет результата');
  if (evidence) await page.evaluate(axe);
  await inspect('warning');
  await press('2','+','1','Shift+ArrowLeft');
  assert.equal(await page.getByRole('alert').innerText(), '');
  const selected = await position();
  assert.equal(selected[3], '1');
  const speech = 'икс Верхний индекс. 2. Конец верхнего индекса. плюс 1';
  const cdp = await page.context().newCDPSession(page);
  const {nodes} = await cdp.send('Accessibility.getFullAXTree');
  const textbox = nodes.find(n => n.role?.value === 'textbox' && n.name?.value === 'Формула');
  assert.equal(textbox?.description?.value, speech);
  await press('Alt+4');
  assert.ok(await focused('dialog button'));
  const dialog = page.getByRole('dialog',{name:'Структура формулы'});
  assert.equal(await dialog.locator('p').innerText(), speech);
  await inspect('dialog');
  await press('Escape');
  assert.ok(await focused('math-field'));
  assert.deepEqual(await position(), selected);
  await press('5');
  assert.equal(await page.locator('pre').innerText(), 'x^{2}+5');
  const edited = await position();
  await press('Tab','ArrowDown');
  assert.ok(await focused('select'));
  assert.equal(await page.getByRole('combobox',{name:'Формат результата'}).inputValue(), 'ascii');
  assert.equal(await page.locator('pre').innerText(), 'x^2+5');
  assert.deepEqual(await position(), edited);
  await inspect('ascii');
  await press('Tab','Enter');
  assert.ok(await focused('dialog button'));
  assert.match(await dialog.innerText(), /плюс 5/);
  await press('Enter');
  assert.ok(await focused('section > button'));
  await press('Shift+Tab','Shift+Tab');
  assert.ok(await focused('math-field'));
  assert.deepEqual(await position(), edited);
  await press('2');
  assert.equal(await page.locator('pre').innerText(), 'x^2+52');
  return checks;
}

export async function referencePanel(browser) {
  return runPanel(browser, await buildPanel('dom', dom), true);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const browser = await launch();
  try { console.log(await referencePanel(browser)); }
  finally { await browser.close(); }
}
