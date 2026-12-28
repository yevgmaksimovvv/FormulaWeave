import { checkWord } from '../docx/navigator.mjs';
// Production editor and offline resources. Only the native WebView is
// replaced. Neither the system clipboard nor an Office process is used.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixture, simulateWord } from './fixture.js';
import { checkPanels } from './panels.mjs';
import { checkKeyboard } from './keyboard.mjs';

const root = resolve(process.argv[2] ?? 'word/.cache/build/web');
const output = process.env.FORMULAWEAVE_EVIDENCE;
if (output) await mkdir(output, { recursive: true });
const origin = 'https://formulaweave.invalid/';
const sources = new Map((await readdir(root, { recursive: true }))
  .filter(name => /^(?:index\.html|.*\.(?:css|js|woff2|svg|ico|png))$/u.test(name))
  .map(name => [origin + name.split(sep).join('/'), resolve(root, name)]));
const data = fixture();
const errors = [], report = {};
const browser = await chromium.launch({ headless: true, args: [
  '--disable-background-networking', '--disable-sync', '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND',
] });
const quick = process.argv.includes('--quick');
async function open(width, height, { file = false, late = false, colors = 'none', scale = 1 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, offline: true, serviceWorkers: 'block',
    locale: 'ru-RU', permissions: [], acceptDownloads: false, forcedColors: colors, deviceScaleFactor: scale });
  await ctx.route('**/*', route => {
    const url = route.request().url();
    if (file && url.startsWith(pathToFileURL(root + sep).href)) return route.continue();
    if (!file && sources.has(url) && route.request().method() === 'GET') return route.fulfill({ path: sources.get(url) });
    errors.push('Неожиданный запрос');
    return route.abort();
  });
  await ctx.addInitScript(simulateWord, { data, delayEditor: late });
  await ctx.addInitScript({ path: fileURLToPath(import.meta.resolve('axe-core/axe.min.js')) });
  const p = await ctx.newPage();
  p.setDefaultTimeout(5000);
  p.on('console', m => { if (['error', 'warning'].includes(m.type())) errors.push(m.text()); });
  p.on('pageerror', e => { errors.push(String(e)); console.error(e); });
  await p.goto(file ? pathToFileURL(resolve(root, 'index.html')).href : origin + 'index.html');
  await p.evaluate(() => document.fonts.ready);
  const get = id => p.locator('#wt-' + id);
  const nav = p.locator('#navigation [aria-controls=word-tools]');
  const requests = action => p.evaluate(action => window.chrome.webview.requests.filter(r => r.action === action), action);
  const ready = () => p.waitForSelector('#wt-work:not([hidden]) #wt-name');
  const prepared = () => p.waitForSelector('#wt-apply:enabled');
  const key = code => p.keyboard.press(code);
  async function shot(name, fullPage = false) {
    await p.mouse.move(1, 1);
    await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    if (output) await p.screenshot({ path: resolve(output, width + '-' + name + '.png'), fullPage, animations: 'disabled' });
    const dimensions = await p.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      panelEnd: Math.ceil(document.querySelector('#word-tools .paper').getBoundingClientRect().bottom + scrollY),
      focus: document.activeElement.id,
      overflowY: [...document.querySelectorAll('#word-tools .dw-math')]
        .filter(el => el.clientHeight && el.scrollHeight > el.clientHeight).map(el => [el.clientHeight, el.scrollHeight]),
      overflow: [...document.querySelectorAll('#navigation button,#word-tools button,#word-tools label,#word-tools h3,#wt-policy,.wt-row')]
        .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.id || el.className),
    }));
    report[width + '-' + name] = dimensions;
    if (name === 'selected' || dimensions.width > width || dimensions.overflow.length || dimensions.overflowY.length) console.log(width, name, dimensions);
    if (!quick) {
      assert.equal(dimensions.width, width, 'Ширина ' + width + ' ' + name);
      assert.deepEqual(dimensions.overflow, [], 'Переполнение ' + width + ' ' + name);
      assert.deepEqual(dimensions.overflowY, [], 'Лишняя прокрутка ' + width + ' ' + name);
    }
  }
  async function selectGroup() {
    await get('symbol').fill('T');
    await get('replace').fill('τ');
    await get('role').selectOption('denominator');
    await get('sectionId').selectOption('s1');
    assert.equal(await p.locator('#wt-rows .wt-row').count(), 4);
    await get('all').check();
    await prepared();
  }
  return { ctx, p, get, nav, requests, ready, prepared, key, shot, selectGroup, width, height };
}

async function example(width, height) {
  const t = await open(width, height);
  const { ctx, p, get, nav, requests, ready, prepared, key, shot, selectGroup } = t;
  try {
    assert.equal((await requests('tools.scan')).length, 0);
    await nav.click();
    await ready();
    assert.equal(await get('name').textContent(), 'Период и температура.docx');
    assert.equal((await requests('tools.scan')).length, 1);
    await shot('open', true);
    await selectGroup();
    await p.evaluate(() => window.scrollTo(0, 0));
    await shot('selected');
    assert.ok(await p.locator('#notification').isHidden());
    if (!quick && width >= 700) assert.ok(report[width + '-selected'].panelEnd <= height);
    if (!quick) await audit(t, 'selected');
    if (width < 700) {
      await shot('full', true);
      assert.equal(await get('picked').innerText(), 'Выбрано 4');
      assert.ok(await p.evaluate(() => {
        const rows = document.getElementById('wt-rows');
        const apply = document.getElementById('wt-apply');
        return (rows.compareDocumentPosition(apply) & Node.DOCUMENT_POSITION_FOLLOWING) &&
          rows.getBoundingClientRect().bottom <= apply.getBoundingClientRect().top;
      }));
      await get('rows').locator('.wt-jump').last().focus();
      await key('Tab');
      assert.equal(await p.evaluate(() => document.activeElement.id), 'wt-apply');
      await shot('after-comparison');
      if (width === 360) {
        for (const w of [760, 360]) {
          await p.setViewportSize({ width: w, height });
          await p.waitForFunction(narrow => {
            const parent = document.getElementById('wt-submit').parentElement;
            return parent.classList.contains(narrow ? 'wt-results' : 'wt-summary');
          }, w < 700);
          assert.equal(await p.evaluate(() => document.activeElement.id), 'wt-apply');
        }
      }
    }
    assert.equal(await p.locator('#wt-rows mfrac').count(), 8);
    assert.equal(await p.locator('#wt-rows .dw-removed').count(), 4);
    assert.equal(await p.locator('#wt-rows .dw-added').count(), 4);
    assert.match(await get('rows').innerText(), /Таблица 1/);
    await p.locator('#wt-rows input[data-choice="m2"]').focus();
    await key('Space');
    await prepared();
    assert.match(await get('apply').innerText(), /3 замены/);
    await shot('three', true);
    assert.ok(await get('all').evaluate(e => e.indeterminate));
    assert.equal(await p.evaluate(() => document.activeElement.dataset.choice), 'm2');
    if (width < 700) {
      await get('fold').click();
      await shot('folded', true);
      await get('fold').click();
    }
    await get('search-tab').focus(); await key('ArrowRight');
    await shot('number', true);
    if (!quick) await audit(t, 'number');
    assert.equal(await get('link').isDisabled(), true);
    assert.match(await get('position').innerText(), /Под формулой/);
    await get('number').focus(); await key('Enter');
    await get('next').waitFor();
    await shot('numbered');
    await confirmed(t, 'Добавлен номер (5)');
    await p.evaluate(() => { window.chrome.webview.cursor = null; });
    await get('next').click(); await ready();
    await p.locator('#wt-targets input[value=m5]').check();
    await shot('link', true);
    if (!quick) await audit(t, 'link');
    assert.equal(await get('link').isEnabled(), true);
    await get('link').click(); await get('next').waitFor();
    await shot('linked');
    await confirmed(t, 'Вставлена ссылка (5)');
    assert.deepEqual(await p.evaluate(() => window.chrome.webview.read().refs), ['m5']);
    if (!quick) await exercise(t);
  } finally { await ctx.close(); }
}

async function confirmed({ p, get }, text) {
  assert.equal(await get('outcome').textContent(), text);
  assert.match(await get('advice').innerText(), /Ctrl\+Z/);
  assert.ok(await p.evaluate(() => document.activeElement.id === 'wt-next' &&
    ['wt-outcome', 'wt-next'].every(id => {
      const r = document.getElementById(id).getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight;
    })));
}

async function audit({ p, width }, name) {
  const accessibility = await p.evaluate(async () => {
    const run = await axe.run(document, { preload: false, runOnly: { type: 'tag',
      values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return { version: axe.version, passes: run.passes.length, incomplete: run.incomplete.map(test => test.id),
      violations: run.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => [n.target, n.failureSummary]) })) };
  });
  report[width + '-' + name].axe = accessibility;
  assert.deepEqual(accessibility.violations, [], 'axe ' + width + ' ' + name);
  if (output && width === 1000) report[width + '-' + name].ax = await p.locator('#word-tools').ariaSnapshot();
}

async function exercise(t) {
  const { p, get, requests, ready, prepared, key, shot, selectGroup, width } = t;
  await key('Enter');
  await ready();
  assert.equal((await requests('tools.reference')).length, 1);
  assert.equal(await get('link').isDisabled(), true);
  await p.evaluate(() => { window.chrome.webview.cursor = 'm6'; window.chrome.webview.deactivate(); });
  await get('failure').waitFor();
  assert.ok(!(await p.locator('#word-tools').textContent()).includes('Период и температура'));
  await get('next').click();
  await ready();
  assert.match(await get('position').innerText(), /той же строке/);
  await shot('inline', true);
  await get('number').click();
  await get('next').waitFor();
  await confirmed(t, 'Добавлен номер (6)');
  await p.evaluate(() => { window.chrome.webview.cursor = null; });
  await get('next').click(); await ready();
  assert.equal(await p.locator('#wt-targets input').count(), 6);
  await p.locator('#wt-targets input[value=m5]').focus(); await key('Space'); await key('ArrowDown');
  assert.match(await get('link').innerText(), /\(6\)/);
  await get('link').focus(); await key('Enter');
  await get('next').waitFor(); await confirmed(t, 'Вставлена ссылка (6)');
  await shot('six-links');
  await get('next').click(); await ready();
  assert.equal((await requests('tools.reference')).length, 2);
  if (![1000, 360].includes(width)) return;
  await p.evaluate(() => window.chrome.webview.old());
  await get('refresh').click(); await ready();
  assert.match(await get('stale').innerText(), /обновить — 1/);
  await get('update').click();
  await confirmed(t, 'Номера и ссылки обновлены');
  await get('next').click(); await ready();
  await get('numbers-tab').focus(); await key('ArrowLeft');
  await selectGroup();
  await get('all').uncheck();
  assert.ok(await get('apply').isDisabled());
  await get('sectionId').selectOption('s9');
  assert.equal(await p.locator('#wt-rows .wt-row').count(), 1);
  await get('sectionId').selectOption('s1');
  await get('place').selectOption('table');
  assert.equal(await p.locator('#wt-rows .wt-row').count(), 1);
  await get('role').selectOption('numerator');
  assert.match(await get('rows').innerText(), /Совпадений нет/);
  await get('role').selectOption('denominator');
  await get('place').selectOption('');
  await p.evaluate(() => { window.chrome.webview.hold = 'tools.prepare'; });
  await get('all').check();
  await p.waitForFunction(() => window.chrome.webview.held.length === 1);
  await p.locator('#wt-rows input[data-choice="m2"]').uncheck();
  assert.ok(await get('apply').isDisabled());
  await p.evaluate(() => window.chrome.webview.release());
  await prepared();
  assert.match(await get('apply').innerText(), /3 замены/);
  await get('replace').fill('zz');
  await p.waitForFunction(() => document.querySelector('#wt-problem').textContent.includes('одну'));
  assert.ok(await get('apply').isDisabled());
  await get('replace').fill('τ');
  await prepared();
  await get('apply').evaluate(button => { button.click(); button.click(); });
  await confirmed(t, 'Применено замен — 3');
  await shot('applied');
  assert.equal((await requests('tools.apply')).length, 1);
  const state = await p.evaluate(() => window.chrome.webview.read());
  assert.deepEqual(state.items.map(i => i.slots[0]?.symbol ?? ''), ['τ', 'T', 'τ', 'τ', 'T', '']);
  const calls = await requests('tools.apply');
  assert.deepEqual(Object.keys(calls[0]).sort(), ['action', 'id', 'plan']);
  const last = (await requests('tools.prepare')).at(-1);
  assert.deepEqual(Object.keys(last).sort(), ['action', 'id', 'picks', 'text', 'token']);
  assert.ok(last.picks.every(s => /^m[134]\.\d+$/.test(s)));
  await key('Control+z');
  assert.deepEqual(await p.evaluate(() => window.chrome.webview.read()), state);
  await p.evaluate(() => window.chrome.webview.undo());
  await get('failure').waitFor();
  assert.ok(await p.evaluate(() => window.chrome.webview.read().items.every(i => !i.omml.includes('τ'))));
  await p.evaluate(() => window.chrome.webview.redo());
  assert.deepEqual(await p.evaluate(() => window.chrome.webview.read()), state);
  await get('refresh').click(); await ready();
  await get('rows').locator('.wt-jump').first().click();
  assert.match(await get('outcome').innerText(), /выделена в Word/);
  await get('next').click(); await ready();
  await get('numbers-tab').click();
  assert.match(await get('selected').innerText(), /абзац 3/);
  await p.locator('#navigation [aria-controls=docx]').click();
  assert.equal(await p.locator('#word-tools math').count(), 0);
  assert.equal(await get('name').textContent(), '');
  assert.equal((await requests('tools.reset')).length, 1);
  assert.ok(await p.locator('#docx').isVisible());
}

async function notation() {
  const { ctx, p, nav, ready, get, prepared, requests } = await open(360, 780);
  try {
    const items = structuredClone(data.items);
    for (const row of items.slice(0, 4)) row.chapter1 = 1;
    const cyrillic = items[3];
    const slot = cyrillic.slots[0];
    cyrillic.omml = cyrillic.omml.slice(0, slot.offset) + 'Т' + cyrillic.omml.slice(slot.offset + 1);
    slot.symbol = 'Т';
    items[1].omml = items[0].omml;
    items[1].slots = items[0].slots.map(s => ({ ...s, key: 'm2.' + s.offset }));
    await p.evaluate(items => window.chrome.webview.setInventory({
      items, fields: 0, pictures: 0, embedded: 0,
    }), items);
    await nav.click(); await ready();
    const group = get('notationGroup');
    const blocked = async () => assert.ok(await get('apply').isHidden() || await get('apply').isDisabled());
    await get('notation').selectOption('repeats');
    await group.selectOption({ index: 1 });
    await blocked();
    assert.ok(await get('rows').locator('.wt-row').count() >= 2);
    await get('notation').selectOption('symbols');
    await blocked();
    const labels = await group.locator('option').allTextContents();
    assert.ok(labels.some(label => label.includes('Т')));
    const latin = labels.flatMap((label, index) =>
      label.includes('T') && /знаменател/i.test(label) ? [index] : []);
    assert.ok(latin.length >= 2);
    for (const index of latin) {
      await group.selectOption({ index });
      if (await get('rows').locator('.wt-row[data-id=m1]').count()) break;
    }
    assert.deepEqual(await get('rows').locator('.wt-row').evaluateAll(rows => rows.map(r => r.dataset.id)),
      ['m1', 'm2', 'm3']);
    await get('replace').fill('τ');
    await get('all').check(); await prepared();
    await get('rows').locator('input[data-choice=m2]').uncheck(); await prepared();
    assert.equal(await get('rows').locator('.dw-added').count(), 2);
    assert.deepEqual((await requests('tools.prepare')).at(-1).picks.slice().sort(),
      [items[0].slots[0].key, items[2].slots[0].key]);
    await get('apply').click(); await get('next').waitFor();
    assert.equal((await requests('tools.apply')).length, 1);
    const read = () => p.evaluate(() => window.chrome.webview.read().items);
    assert.deepEqual((await read()).map(row => row.omml), items.map((row, i) => {
      if (i !== 0 && i !== 2) return row.omml;
      const at = row.slots[0].offset;
      return row.omml.slice(0, at) + 'τ' + row.omml.slice(at + 1);
    }));
    await p.evaluate(() => window.chrome.webview.undo());
    assert.deepEqual(await read(), items);
  } finally { await ctx.close(); }
}

async function chapters() {
  const { ctx, p, nav, ready, get, requests, key, shot } = await open(360, 780);
  try {
    await nav.click(); await ready(); await get('numbers-tab').click();
    await get('number').focus(); await key('Tab');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'wt-mode');
    const before = await p.evaluate(() => window.chrome.webview.read());
    await get('mode').selectOption('chapter');
    await get('source').selectOption('h2');
    assert.ok(await get('update').isDisabled());
    await get('revert').click();
    assert.equal(await get('mode').inputValue(), 'continuous');
    assert.ok(await get('number').isEnabled());
    await get('mode').selectOption('chapter');
    await get('source').selectOption('h1');
    await get('separator').selectOption('dash');
    await get('align').selectOption('left');
    assert.match(await get('sample').innerText(), /\d+-\d+/);
    assert.ok(await get('number').isDisabled());
    assert.equal((await requests('tools.update')).length, 0);
    assert.deepEqual(await p.evaluate(() => window.chrome.webview.read()), before);
    await shot('chapters', true);
    await get('update').click(); await get('next').waitFor();
    assert.deepEqual((await requests('tools.update')).map(r => r.scheme), ['h1.dash.left']);
    await get('next').click(); await ready();
    assert.equal(await get('align').inputValue(), 'left');
    assert.match(await get('number').innerText(), /2-3/);
    await get('number').click(); await get('next').waitFor();
    const rows = await p.evaluate(() => window.chrome.webview.read().items);
    assert.deepEqual(rows.slice(0, 5).map(x => x.number), ['1-1', '1-2', '2-1', '2-2', '2-3']);
    await p.evaluate(() => { window.chrome.webview.undo(); window.chrome.webview.undo(); });
    assert.deepEqual(await p.evaluate(() => window.chrome.webview.read()), before);
  } finally { await ctx.close(); }
}

async function boundaries() {
  const file = await open(760, 600, { file: true });
  assert.equal(await file.nav.count(), 0);
  assert.equal((await file.requests('tools.scan')).length, 0);
  await file.ctx.close();
  const t = await open(1000, 700, { late: true });
  const { p, get, nav, ready, prepared, selectGroup, shot } = t;
  try {
    await p.locator('#source').fill('q');
    await nav.click(); await ready();
    await get('symbol').focus();
    await p.evaluate(omml => window.chrome.webview.release({ kind: 'equation', omml }), data.items[0].omml);
    await p.waitForFunction(() => !document.getElementById('word-selection').disabled);
    assert.equal(await p.locator('#source').inputValue(), 'q');
    assert.ok(await p.evaluate(() => document.activeElement.id === 'wt-symbol'));
    await selectGroup();
    await p.evaluate(() => { window.chrome.webview.stale = true; });
    await get('apply').click();
    await get('failure').waitFor();
    assert.match(await get('failure').innerText(), /цель/);
    assert.equal(await p.locator('#word-tools math').count(), 0);
    await p.evaluate(() => { window.chrome.webview.stale = false; window.chrome.webview.extras(); });
    await get('next').click(); await ready();
    await get('role').selectOption('denominator');
    await get('sectionId').selectOption('s1');
    assert.ok(await get('skips').isVisible());
    assert.match(await get('skips').textContent(), /Скрытый фрагмент/);
    assert.ok(await p.locator('[data-choice=m8]').isDisabled());
    await p.locator('.wt-occurrences input').last().check(); await prepared();
    assert.equal(await p.locator('.wt-row[data-id=m7] .dw-added').count(), 1);
    await shot('skipped', true);
    await p.evaluate(() => { window.chrome.webview.other = true; window.chrome.webview.name = 'Другой.docx'; });
    await p.locator('#navigation [aria-controls=editorPanel]').click();
    await nav.click();
    await get('failure').waitFor();
    assert.ok(!(await p.locator('#word-tools').textContent()).includes('Другой.docx'));
    await get('next').click(); await ready();
    assert.equal(await get('name').textContent(), 'Другой.docx');
    assert.ok(await p.evaluate(() => window.chrome.webview.requests.at(-1).refresh === true));
    await p.evaluate(() => { window.chrome.webview.blocked = true; });
    await get('refresh').click(); await get('failure').waitFor();
    assert.match(await get('failure').innerText(), /защищён/);
    await p.evaluate(() => {
      const c = window.chrome.webview;
      c.blocked = false; c.stress(); c.hold = 'tools.scan';
      c.name = 'Z:\\secret\\raw.docx';
    });
    await get('next').click();
    await p.waitForFunction(() => window.chrome.webview.held.length === 1);
    await p.locator('#navigation [aria-controls=editorPanel]').click();
    await p.evaluate(() => window.chrome.webview.release());
    assert.equal(await get('name').textContent(), '');
    await nav.click(); await ready();
    assert.equal(await get('name').textContent(), 'Документ Word');
    assert.equal(await p.locator('#wt-rows .wt-row').count(), 12);
    await p.waitForSelector('#wt-rows .dw-math[tabindex="0"]');
    await get('page').getByRole('button', { name: 'Дальше' }).click();
    assert.equal(await p.locator('#wt-rows .wt-row').count(), 2);
  } finally { await t.ctx.close(); }
}
async function interrupted(width) {
  const t = await open(width, 720, { colors: 'active' });
  const { p, nav, ready, get, requests, selectGroup, shot } = t;
  try {
    await nav.click(); await ready();
    await selectGroup();
    await shot('contrast', true);
    assert.ok(await p.locator('#wt-rows .dw-added').first().evaluate(n =>
      getComputedStyle(n).textDecorationLine.includes('underline')));
    await p.evaluate(() => { window.chrome.webview.hold = 'tools.apply'; });
    await get('apply').click();
    await p.waitForFunction(() => window.chrome.webview.held.length === 1);
    await p.evaluate(() => window.chrome.webview.deactivate());
    await get('failure').waitFor();
    await p.evaluate(() => window.chrome.webview.release());
    assert.match(await get('failure').innerText(), /историю отмены/);
    assert.equal(await get('outcome').textContent(), '');
    assert.equal(await p.locator('#word-tools math').count(), 0);
    await get('next').click(); await ready();
    assert.equal((await requests('tools.apply')).length, 1);
  } finally { await t.ctx.close(); }
}

try {
  if (!quick && !process.argv.includes('--combined')) await checkKeyboard(open, report);
  if (!process.argv.includes('--combined') && !process.argv.includes('--keyboard')) {
    for (const [w, h] of [[1050, 760], [1000, 700], [760, 600], [360, 780], [320, 680], [240, 520], [180, 390]]) {
      await example(w, h);
    }
    if (!quick) {
      await checkWord(open);
      await notation();
      await chapters();
      await boundaries();
      for (const w of [360, 1000]) await interrupted(w);
    }
  }
  if (!quick && !process.argv.includes('--keyboard')) await checkPanels(open, output, report);
  assert.deepEqual(errors, []);
} finally {
  if (output) await writeFile(resolve(output, 'checks.json'), JSON.stringify({ browser: browser.version(), report, errors }, null, 2));
  await browser.close();
}
