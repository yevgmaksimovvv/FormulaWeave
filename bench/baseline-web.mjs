import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { verifyCopy } from './baseline-docx.mjs';

export const context = {
  viewport:{ width:1366, height:860 }, deviceScaleFactor:1, locale:'ru-RU',
  offline:true, permissions:[], serviceWorkers:'block', acceptDownloads:true,
};
export const timerMs = 10;

function isolate() {
  Object.defineProperty(navigator, 'clipboard', { value:{} });
  for (const type of ['cut','copy','paste']) window.addEventListener(type, e => {
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}

function startTimer(ms) {
  let last = performance.now(), longest = 0, ticks = 0;
  function tick() {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }
  const timer = setInterval(() => { tick(); ticks++; }, ms);
  window.stopTimer = () => {
    clearInterval(timer);
    tick(); // Include the last partial interval even if the UI was blocked.
    return { ticks, longest };
  };
}

async function renderer(session) {
  const { processInfo } = await session.send('SystemInfo.getProcessInfo');
  const pages = processInfo.filter(p => p.type === 'renderer');
  assert.equal(pages.length, 1, 'Expected one renderer');
  const pid = pages[0].id;
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  return pid;
}

// Read the OS high-water mark, including synchronous work between timer ticks.
// Each trial owns a fresh browser with one page.
function peakRss(pid) {
  if (process.platform === 'win32') {
    return Number(execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',
      '(Get-Process -Id ' + pid + ' -ErrorAction Stop).PeakWorkingSet64'],
    { encoding:'utf8', windowsHide:true, stdio:['ignore','pipe','ignore'], timeout:30000 }));
  }
  if (process.platform === 'linux') {
    const status = readFileSync('/proc/' + pid + '/status', 'utf8');
    return Number(status.match(/^VmHWM:\s+(\d+) kB$/m)?.[1]) * 1024;
  }
  throw Error('Renderer peak RSS requires Windows or Linux');
}

// Preserve the failure even if the operating system counter is slow. Never
// print command output, the environment or an untrusted error message.
export function failureCode(step, error) {
  const timeout = error.name === 'TimeoutError' || error.code === 'ETIMEDOUT';
  const suffix = step === 'memory-counter' && !timeout &&
    ['ENOENT', 'EACCES', 'EPERM', 'ESRCH', 'EAGAIN'].includes(error.code) ? error.code :
    step === 'memory-counter' && !timeout && Number.isInteger(error.status) ? 'exit-' + error.status : '';
  return step + ':' + (timeout ? 'timeout' : suffix || 'failed');
}

export async function trial(sample, buffer, entry = new URL('../dist/index.html', import.meta.url), indexProbe = false) {
  assert.equal(entry.protocol, 'file:');
  const errors = [];
  const metrics = {};
  const result = { name:sample.name, errors, metrics };
  let browser, step = 'launch';
  try {
    const launch = performance.now();
    browser = await chromium.launch({ headless:true });
    metrics.launchMs = performance.now() - launch;
    result.chromium = browser.version();
    step = 'startup';
    const ctx = await browser.newContext(context);
    await ctx.addInitScript(isolate);
    if (indexProbe) await ctx.addInitScript(() => {
      window.Worker = class extends Worker {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', ({ data }) => {
            if (data?.indexReport) window.measuredIndex = data.indexReport;
          });
        }
      };
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', () => errors.push('page-error'));
    page.on('requestfailed', () => errors.push('request-failed'));
    page.on('console', m => { if (m.type() === 'error') errors.push('console-error'); });
    page.on('request', r => { if (/^(https?|wss?):/i.test(r.url())) errors.push('network'); });
    const ready = performance.now();
    await page.goto(entry.href);
    await page.waitForFunction(() => document.activeElement?.tagName === 'MATH-FIELD' &&
      document.activeElement.shadowRoot?.activeElement?.matches('[part~="keyboard-sink"]'));
    await page.evaluate(() => document.fonts.ready);
    metrics.startupMs = performance.now() - ready;
    step = 'input';
    const input = performance.now();
    await page.keyboard.type('x');
    await page.waitForFunction(() => document.querySelector('math-field').value === 'x');
    metrics.inputMs = performance.now() - input;
    await page.locator('#navigation [aria-controls="docx"]').click();
    const dw = id => page.locator('#dw-' + id);
    // Poll on frames for both versions. Locator retries can add hundreds of
    // milliseconds precisely when the renderer is free to answer early.
    const settled = () => page.waitForFunction(() =>
      !document.querySelector('#dw-document').hidden && !document.querySelector('#docx[aria-busy=true]'));
    const field = name => page.locator('#dw-filters [name="' + name + '"]');
    step = 'renderer';
    const session = await browser.newBrowserCDPSession();
    const pid = await renderer(session);
    await page.evaluate(startTimer, timerMs);
    step = 'open';
    const start = performance.now();
    await dw('file').setInputFiles({ name:'sample.docx', buffer,
      mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    await settled();
    assert.equal(await dw('reason').textContent(), '');
    const opened = performance.now();
    metrics.openMs = opened - start;
    step = 'search';
    await field('role').selectOption('denominator');
    await settled();
    await field('find').fill('T');
    await settled();
    const total = sample.count + (sample.tables ? 2 : 0);
    assert.equal(await dw('count').innerText(), 'Найдено ' + sample.count + ' из ' + total + ' формул');
    const found = performance.now();
    metrics.searchMs = found - opened;
    step = 'preview';
    await field('replace').fill('τ');
    await settled();
    await dw('all').check();
    await page.waitForFunction(() => document.querySelector('#dw-apply:enabled'));
    assert.equal(await dw('apply').innerText(), 'Применить ' + sample.count + ' замен');
    assert.equal(await dw('warning').textContent(), '');
    const preview = performance.now();
    metrics.previewMs = preview - found;
    metrics.toPreviewMs = preview - start;
    step = 'apply';
    await dw('apply').click();
    await page.waitForFunction(() => document.querySelector('#dw-save:enabled'));
    assert.equal(await dw('count').innerText(), 'Применено замен — ' + sample.count);
    const applied = performance.now();
    metrics.applyMs = applied - preview;
    step = 'save';
    const [download] = await Promise.all([page.waitForEvent('download'), dw('save').click()]);
    const bytes = await (await download.createReadStream()).toArray();
    const saved = performance.now();
    metrics.saveMs = saved - applied;
    metrics.processingMs = saved - start;
    step = 'timer';
    const { ticks, longest } = await page.evaluate(() => window.stopTimer());
    assert.ok(ticks > 0);
    result.ticks = ticks;
    metrics.longestGapMs = longest;
    step = 'memory-renderer';
    assert.equal(await renderer(session), pid);
    step = 'memory-counter';
    metrics.peakRendererBytes = peakRss(pid);
    step = 'memory-value';
    assert.ok(Number.isSafeInteger(metrics.peakRendererBytes) && metrics.peakRendererBytes > 0);
    step = 'integrity';
    result.mode = await page.locator('#docx').getAttribute('data-processor');
    result.workers = page.workers().length;
    if (indexProbe) result.indexReport = await page.evaluate(() => window.measuredIndex);
    assert.equal(await dw('alert').textContent(), '');
    result.documentSha256 = verifyCopy(sample, Buffer.concat(bytes));
  } catch (error) {
    errors.push(failureCode(step, error));
  } finally {
    if (browser) await browser.close().catch(() => errors.push('close'));
  }
  return result;
}
