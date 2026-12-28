import assert from 'node:assert/strict';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.argv.length !== 3 ||
    !process.argv[2] || resolve(process.argv[2]).startsWith('\\\\'))
  throw Error('Requires GitHub-hosted Windows and a verified local extracted kit');

const kit = resolve(process.argv[2]);
const entry = pathToFileURL(resolve(kit, 'index.html')).href;
const report = {
  scope: 'Automation only, extracted ZIP, offline Chromium, two fresh contexts, no Word',
  ms: {}, actionsBeforeFraction: [], errors: [],
};
let stage = 'browser';
const now = () => performance.now();
const elapsed = start => Math.round(now() - start);
const browser = await chromium.launch({ headless: true, args: ['--disable-background-networking'] });
report.chromium = browser.version();

async function open(label) {
  stage = label;
  const ctx = await browser.newContext({
    offline: true, permissions: [], serviceWorkers: 'block', locale: 'ru-RU',
    viewport: { width: 1366, height: 768 }, acceptDownloads: true,
  });
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async read() { return []; }, async readText() { return ''; },
      async write() {}, async writeText() {},
    } });
    for (const type of ['copy', 'cut', 'paste']) addEventListener(type, event => {
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  });
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:' && !url.host &&
        fileURLToPath(url).startsWith(kit + sep)) return route.continue();
    report.errors.push('unexpected request');
    return route.abort();
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', () => report.errors.push('page error'));
  page.on('requestfailed', () => report.errors.push('failed request'));
  page.on('dialog', async dialog => {
    report.errors.push('unexpected dialog');
    await dialog.dismiss();
  });
  const start = now();
  await page.goto(entry);
  await page.locator('#editor').waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => document.activeElement?.id === 'editor');
  report.ms[label] = elapsed(start);
  assert.equal(await page.inputValue('#source'), '');
  assert.equal(await page.inputValue('#format'), 'auto');
  return page;
}

async function fraction(page, digit) {
  await page.waitForFunction(expected => {
    const field = document.querySelector('#editor');
    return field.getClientRects().length && field.value === expected && !field.errors.length;
  }, '\\frac{\\sqrt{x+1}}{y-' + digit + '}');
  assert.ok(await page.locator('#copy').isEnabled());
}

async function hints(page) {
  return page.evaluate(() => ['hint', 'warning', 'latexHints'].filter(id => {
    const el = document.getElementById(id);
    return el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' &&
      el.textContent.trim();
  }));
}

const docx = page => page.locator('#navigation [aria-controls="docx"]').click();
try {
  const page = await open('navigationToReady');
  stage = 'README quick input';
  report.initialHintRegions = await hints(page);
  const start = now();
  await page.keyboard.press('Alt+2');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'source');
  report.actionsBeforeFraction.push('choose quick input (Alt+2)');
  await page.keyboard.type('sqrt(x+1)/(y-2)');
  report.actionsBeforeFraction.push('type README expression');
  await fraction(page, '2');
  report.ms.readyToFraction = elapsed(start);
  report.fractionHintRegions = await hints(page);
  report.scriptedChoices = 1;
  stage = 'edit denominator';
  const edit = now();
  for (const key of ['End', 'ArrowLeft', 'Backspace', '5']) await page.keyboard.press(key);
  await fraction(page, '5');
  report.ms.edit = elapsed(edit);

  stage = 'export DOCX';
  const save = now();
  await docx(page);
  await page.click('#dw-single');
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.click('#dw-confirm'),
  ]);
  assert.match(download.suggestedFilename(), /\.docx$/i);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const buffer = Buffer.concat(chunks);
  assert.ok(buffer.length);
  report.ms.exportDocx = elapsed(save);
  await page.context().close();

  const fresh = await open('repeatNavigationToReady');
  stage = 'reopen DOCX in clean context';
  const reopen = now();
  await docx(fresh);
  await fresh.locator('#dw-file').setInputFiles({
    name: 'fraction.docx', buffer,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  await fresh.locator('#dw-document').waitFor();
  await fresh.locator('.dw-edit').click();
  await fraction(fresh, '5');
  report.ms.reopenDocx = elapsed(reopen);
  stage = 'edit reopened equation';
  const source = fresh.locator('#source');
  const value = await source.inputValue();
  assert.equal(value, '\\frac{\\sqrt{x+1}}{y-5}');
  await source.fill(value.replace('y-5', 'y-6'));
  await fraction(fresh, '6');
  await fresh.context().close();
  assert.deepEqual(report.errors, []);
  stage = 'passed';
} finally {
  console.log('Portable entry', JSON.stringify({ stage, ...report }));
  await browser.close();
}
