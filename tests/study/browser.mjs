import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { organizer } from './organizer.mjs';
import { keyboard } from './keyboard.mjs';

const dist = new URL('../../study/dist/', import.meta.url);
const screenshots = new URL(`../../study/.local/screenshots/${Date.now()}/`, import.meta.url);
const capture = process.argv.includes('--screenshots');
if (capture) await mkdir(screenshots, { recursive: true });

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({
    locale: 'ru-RU', offline: true, serviceWorkers: 'block', permissions: [],
    viewport: { width: 1366, height: 768 },
  });
  const errors = [], downloads = [];
  await context.route('**/*', route => {
    if (route.request().url().startsWith(dist.href)) return route.continue();
    errors.push('Request outside study/dist');
    return route.abort();
  });
  await context.addInitScript({ path: fileURLToPath(import.meta.resolve('axe-core/axe.min.js')) });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined });
    for (const name of ['copy', 'cut', 'paste']) window.addEventListener(name, event => {
      if (event.isTrusted) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) errors.push(message.text());
  });
  page.on('download', item => downloads.push(item));
  page.on('requestfailed', item => errors.push(item.failure().errorText));
  const click = id => page.locator('#' + id).click();
  const select = (id, value) => page.selectOption('#' + id, value);
  const surface = page.frameLocator('#surface');
  const field = surface.locator('#editor');
  const source = surface.locator('#source');

  async function inspect(name, fit = false) {
    await page.evaluate(() => document.fonts.ready);
    for (const frame of page.frames()) {
      // Scan documents independently. file: subframes cannot use axe's postMessage bridge.
      const checks = await frame.evaluate(async () => {
        const scan = await axe.run(document, {
          preload: false, iframes: false,
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
        });
        return {
          violations: scan.violations.map(item => [item.id, item.nodes.map(node => node.target)]),
          storage: [localStorage.length, sessionStorage.length],
          overflow: document.body.scrollWidth > innerWidth,
        };
      });
      assert.deepEqual(checks, { violations: [], storage: [0, 0], overflow: false }, name + ' accessibility or layout');
    }
    if (fit) assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), name);
    if (capture) await page.screenshot({ path: fileURLToPath(new URL(name + '.png', screenshots)), fullPage: true });
  }
  async function start(order = 1, method = 'mathlive') {
    await click('agree');
    await select('order', String(order));
    await select('comparison', method);
    await click('start');
    await page.locator('#task').waitFor();
  }
  async function report() {
    return JSON.parse(await page.locator('#preview').textContent());
  }

  await page.goto(new URL('index.html', dist).href);
  assert.equal(await page.locator('iframe, form, #download').count(), 0);
  await inspect('consent');
  await click('decline');
  await click('restart');
  await start();
  await field.waitFor();
  await source.fill('privateCanary');
  await click('leave');
  assert.equal(await page.locator('iframe, #preview, #download').count(), 0);
  await click('restart');
  await click('agree');
  await select('experience', 'first');
  await select('prior', 'none');
  await inspect('setup');
  await click('start');
  await field.waitFor();
  assert.equal(await source.inputValue(), '');
  assert.equal(await source.getAttribute('placeholder'), null);
  assert.equal(await surface.locator('#guide:visible,#examples:visible,#copy:visible,#hint:visible').count(), 0);
  await inspect('first-task', true);
  await surface.getByRole('button', { name: 'Дробь', exact: true }).click();
  await surface.getByRole('button', { name: 'Корень', exact: true }).click();
  await page.keyboard.type('a+3');
  await page.keyboard.press('Tab');
  await page.keyboard.type('b-4');
  await inspect('first-formula', true);
  await click('checkpoint');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('6');
  await inspect('edit', true);
  await click('checkpoint');
  assert.equal(await page.locator('math, #preview, #download').count(), 0);
  await inspect('questions');
  await page.locator('.scale label').nth(3).click();
  await page.fill('#errors', '0');
  await page.fill('#requests', '1');
  await select('assistance', 'yes');
  await select('difficulty', 'entry');
  await click('continue');
  await field.waitFor();
  assert.equal(await source.count(), 0);
  await inspect('mathlive');
  await page.keyboard.type('sqrtm+2');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('/n-5');
  await click('checkpoint');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('7');
  await click('checkpoint');
  await click('continue');
  await inspect('review');
  assert.equal(downloads.length, 0);
  const result = await report();
  assert.deepEqual(Object.keys(result).sort(), ['comparison', 'experience', 'order', 'prior', 'tasks', 'version']);
  assert.equal(result.experience, 'first');
  assert.equal(result.prior, 'none');
  for (const task of result.tasks) {
    assert.equal(task.completed, true);
    assert.equal(task.firstCorrect, true);
    assert.equal(task.finalCorrect, true);
    assert.ok(task.firstMatchMs !== null && task.firstMatchMs <= task.firstMs && task.firstMs <= task.elapsedMs);
    assert.deepEqual(Object.keys(task).sort(), [
      'actions', 'completed', 'difficulty', 'effort', 'elapsedMs', 'errors', 'finalCorrect',
      'firstCorrect', 'firstMatchMs', 'firstMs', 'helpReceived', 'helpRequests', 'manualActions',
      'method', 'stopReason', 'variant',
    ]);
  }
  const [first, second] = result.tasks;
  assert.deepEqual([first.actions.keys, first.actions.pointers], [9, 2]);
  assert.deepEqual([second.actions.keys, second.actions.pointers], [14, 0]);
  assert.deepEqual([first.errors, first.helpRequests, first.helpReceived, first.effort], [0, 1, true, 4]);
  assert.deepEqual([second.errors, second.helpRequests, second.helpReceived, second.effort], [null, null, null, null]);
  const pending = page.waitForEvent('download');
  await click('download');
  const file = await pending;
  assert.equal(file.suggestedFilename(), 'formulaweave-study.json');
  const bytes = [];
  for await (const chunk of await file.createReadStream()) bytes.push(chunk);
  const text = Buffer.concat(bytes).toString('utf8');
  assert.deepEqual(JSON.parse(text), result);
  assert.doesNotMatch(text, /privateCanary|a\+3|m\+2|sqrt|frac|file:|https?:|\.html|\.docx|@/i);
  await click('discard');
  await click('restart');

  // Matching once while typing does not imply a correct submission.
  await start(3);
  await source.fill('sqrt(m+2)/(n-5)');
  await page.keyboard.press('Control+a');
  await source.fill('sqrt(m+2)/(n-0)');
  await click('checkpoint');
  assert.ok(await source.evaluate(node => document.activeElement === node));
  await source.fill('sqrt(m+2)/(n-7)');
  await click('checkpoint');
  await click('early');
  const [corrected] = (await report()).tasks;
  assert.ok(corrected.firstMatchMs !== null);
  assert.deepEqual([corrected.firstCorrect, corrected.finalCorrect, corrected.actions.keys], [false, true, 1]);
  await page.reload();
  assert.equal(await page.locator('#preview, #download, iframe').count(), 0);

  // Only test the manual form. No other application is opened or observed.
  await page.setViewportSize({ width: 320, height: 700 });
  await start(2, 'docs');
  assert.equal(await page.locator('iframe').count(), 0);
  await inspect('external-narrow');
  await click('checkpoint');
  await click('checkpoint');
  await page.fill('#manualActions', '17');
  await click('continue');
  await field.waitFor();
  await inspect('first-task-narrow');
  await source.fill('privateCanary');
  await click('checkpoint');
  await click('stop');
  await select('reason', 'declined');
  await click('continue');
  await inspect('manual-narrow');
  const manual = (await report()).tasks[0];
  assert.deepEqual([manual.actions, manual.manualActions, manual.firstMatchMs], [null, 17, null]);
  assert.deepEqual([manual.firstCorrect, manual.finalCorrect], [null, null]);
  await select('first', 'observer.no');
  await select('final', 'self.yes');
  const [external, stopped] = (await report()).tasks;
  assert.deepEqual([external.firstCorrect, external.firstCheckedBy, external.finalCorrect, external.finalCheckedBy],
    [false, 'observer', true, 'self']);
  assert.deepEqual([stopped.firstCorrect, stopped.finalCorrect, stopped.stopReason], [false, null, 'declined']);
  assert.doesNotMatch(await page.locator('#preview').textContent(), /privateCanary/);
  await click('discard');
  await click('restart');
  await start(4, 'word');
  await click('stop');
  await select('reason', 'technical');
  await click('early');
  const partial = await report();
  assert.equal(partial.tasks.length, 1);
  assert.deepEqual([partial.tasks[0].completed, partial.tasks[0].firstMs, partial.tasks[0].stopReason], [false, null, 'technical']);
  await click('discard');
  await keyboard(page);
  assert.equal(downloads.length, 1);
  assert.deepEqual(errors, []);
  await context.close();
  await organizer(browser, result, partial, capture ? screenshots : null);
  console.log(`Chromium ${browser.version()}: offline technical checks passed. No participant observations.`);
} finally {
  await browser.close();
}
