import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { maxBytes, maxFiles } from '../../study/records.js';

const dist = new URL('../../study/dist/', import.meta.url);

export async function organizer(browser, first, partial, screenshots) {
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
  await context.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  const page = await context.newPage();
  // Keep file chooser interception enabled between successive keyboard selections.
  let chooserEvents = 0;
  page.on('filechooser', () => { chooserEvents++; });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', event => { if (['error', 'warning'].includes(event.type())) errors.push(event.text()); });
  page.on('download', item => downloads.push(item));
  page.on('requestfailed', item => errors.push(item.failure().errorText));
  const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
  const focused = () => page.evaluate(() => document.activeElement.id);
  const json = data => ({ name: 'privateCanary.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
  async function choose(files) {
    assert.equal(await focused(), 'choose');
    const previous = chooserEvents;
    const pending = page.waitForEvent('filechooser');
    await press('Enter');
    await (await pending).setFiles(files);
    assert.equal(chooserEvents, previous + 1);
    await page.waitForFunction(() => !document.getElementById('statusLine').textContent.includes('Проверяем'));
    assert.equal(await page.locator('#files').inputValue(), '');
  }
  async function inspect(name) {
    const state = await page.evaluate(async () => {
      await document.fonts.ready;
      const scan = await axe.run(document, { preload: false, runOnly: { type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
      return {
        storage: [localStorage.length, sessionStorage.length], overflow: document.body.scrollWidth > innerWidth,
        leaked: /privateCanary|onerror/.test(document.body.textContent),
        violations: scan.violations.map(item => [item.id, item.nodes.map(node => node.target)]),
      };
    });
    assert.deepEqual(state, { storage: [0, 0], overflow: false, leaked: false, violations: [] });
    if (screenshots) await page.screenshot({ path: fileURLToPath(new URL(name + '.png', screenshots)), fullPage: true });
  }
  await page.goto(new URL('summary.html', dist).href);
  assert.equal(await page.locator('.cohort, #export:visible').count(), 0);
  await inspect('organizer-empty');
  await press('Tab');
  // The participant export itself is accepted. Help and missing answers preclude a timed pair.
  await choose([json(first)]);
  assert.equal(await page.locator('.cohort').count(), 1);
  assert.equal(await page.locator('.pair').count(), 0);
  assert.match(await page.locator('details').textContent(), /помогали/);
  const valid = structuredClone(first);
  for (const task of valid.tasks) task.helpReceived = false;
  const duplicate = Object.fromEntries(Object.entries(valid).reverse());
  const bad = json({ ...valid, extra: '<img src="privateCanary" onerror="throw Error()">' });
  const large = { ...bad, buffer: Buffer.alloc(maxBytes + 1) };
  await choose([json(valid), json(duplicate), json(partial), bad, large]);
  assert.equal(await page.locator('.cohort').count(), 2);
  assert.match(await page.locator('#warnings').textContent(), /одинаковые журналы/);
  assert.equal(await page.locator('.pair').count(), 1);
  assert.equal(downloads.length, 0);
  await inspect('organizer-autotest');
  await press('Tab');
  assert.equal(await focused(), 'order');
  await press('ArrowDown', 'ArrowDown');
  assert.equal(await page.locator('.cohort').count(), 0);
  assert.ok(await page.locator('#export').isDisabled());
  await press('ArrowUp', 'Tab');
  assert.equal(await focused(), 'export');
  assert.equal(await page.locator('.cohort').count(), 1);
  const pending = page.waitForEvent('download');
  await press('Enter');
  const file = await pending;
  assert.equal(file.suggestedFilename(), 'formulaweave-summary.json');
  const bytes = [];
  for await (const chunk of await file.createReadStream()) bytes.push(chunk);
  const text = Buffer.concat(bytes).toString('utf8');
  assert.doesNotMatch(text, /privateCanary|onerror|tasks|variant|file:|https?:|\.json|@/);
  const summary = JSON.parse(text);
  assert.deepEqual(summary.input, { selected: 5, duplicates: 1, invalid: 1, oversized: 1, unreadable: 0 });
  assert.deepEqual([summary.accepted, summary.sessions, summary.order], [2, 1, 1]);
  assert.equal(summary.groups[0].medians[0].elapsedDeltaMs, valid.tasks[0].elapsedMs - valid.tasks[1].elapsedMs);
  await press('Shift+Tab', 'Shift+Tab', 'Shift+Tab');
  assert.equal(await focused(), 'reset');
  await press('Space');
  assert.equal(await page.locator('.cohort, #export:visible').count(), 0);
  await page.setViewportSize({ width: 320, height: 700 });
  await choose([json(valid)]);
  await inspect('organizer-narrow-autotest');
  const extreme = structuredClone(valid);
  extreme.tasks[0].elapsedMs = Number.MAX_SAFE_INTEGER;
  await choose([json(extreme)]);
  assert.match(await page.locator('#durationWarning').textContent(), /от 24 часов/);
  assert.equal(await page.locator('.cohort > .pair').count(), 0);
  assert.equal(await page.locator('#includeLong').isChecked(), false);
  await press('Tab');
  assert.equal(await focused(), 'includeLong');
  await press('Space');
  assert.equal(await page.locator('.cohort > .pair').count(), 1);
  await inspect('organizer-duration-autotest');
  await press('Tab', 'Tab');
  assert.equal(await focused(), 'export');
  const saveReview = page.waitForEvent('download');
  await press('Enter');
  const review = [];
  for await (const chunk of await (await saveReview).createReadStream()) review.push(chunk);
  const selected = JSON.parse(Buffer.concat(review).toString('utf8'));
  assert.equal(selected.timing.includeLong, true);
  assert.equal(selected.timing.includedLongPairs, 1);
  assert.equal(selected.groups[0].durationReview[0].withoutLong, null);
  await press('Shift+Tab', 'Shift+Tab', 'Shift+Tab');
  await choose([json(extreme)]);
  assert.equal(await page.locator('#includeLong').isChecked(), false);
  await choose([bad]);
  assert.ok(await page.locator('#duration').isHidden());
  assert.equal(await page.locator('.cohort, #export:visible').count(), 0);
  await choose(Array.from({ length: maxFiles + 1 }, () => bad));
  assert.match(await page.locator('#warnings').textContent(), /не прочитаны/);
  await page.reload();
  assert.equal(await page.locator('.cohort, #export:visible, #reset:visible').count(), 0);
  assert.equal(downloads.length, 2);
  assert.deepEqual(errors, []);
  await context.close();
}
