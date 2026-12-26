// An opt-in local measurement. Timing is never an acceptance threshold in CI.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join, resolve, sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {encodeLibrary} from '../../src/library/catalog.js';
import {expressions, seed} from './profiles.mjs';

const [baseline, count='5'] = process.argv.slice(2);
const rounds = Number(count);
if (!baseline || !Number.isSafeInteger(rounds) || rounds < 1 || rounds > 100) {
  throw Error('Укажите каталог исходной сборки и число повторов от 1 до 100.');
}
const roots = {before:resolve(baseline), after:resolve('dist')};
const builds = {};
for (const [label, root] of Object.entries(roots)) {
  const script = await readFile(join(root,'app.js'));
  builds[label] = createHash('sha256').update(script).digest('hex');
}
assert.notEqual(builds.before, builds.after, 'Для сравнения нужны разные сборки.');

const profiles = {
  empty:null,
  mixed100:await encodeLibrary(expressions(100)),
  mixed200:await encodeLibrary(expressions(200)),
  long200:await encodeLibrary(expressions(200,true)),
};
const waitAfterReady = 20;
const times = [];

function observe(phase) {
  const clock = window.measurement = {};
  if (phase === 'validation') {
    // Listen for the first digest's completion without reading the data or
    // changing the promise. Notify the external driver before parsing begins.
    const digest = crypto.subtle.digest;
    crypto.subtle.digest = function(...args) {
      const result = digest.apply(this, args);
      result.then(() => {
        if (clock.checksum != null) return;
        clock.checksum = performance.now();
        window.startKey();
      });
      return result;
    };
  }
  document.addEventListener('DOMContentLoaded', () => {
    clock.start = performance.now();
    clock.last = clock.start;
    clock.gap = 0;
    function frame() {
      const now = performance.now();
      clock.gap = Math.max(clock.gap, now - clock.last);
      clock.last = now;
      if (clock.loaded && clock.firstFrame && clock.finished) clock.complete = true;
      else requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    const status = document.querySelector('.fw-info p');
    const changed = () => {
      if (status.textContent === 'Хранится в этом профиле.' && !clock.loaded) clock.loaded = performance.now();
    };
    new MutationObserver(changed).observe(status, {childList:true});
    changed();
  }, {once:true});
  document.addEventListener('keydown', event => {
    if (event.key !== 'x') return;
    clock.queued = performance.now() - event.timeStamp;
    clock.sent = event.timeStamp - clock.start;
    requestAnimationFrame(() => {clock.firstFrame = performance.now() - event.timeStamp;});
  }, {capture:true});
  document.addEventListener('keyup', event => {
    if (event.key === '1') clock.finished = true;
  });
}

async function trial(browser, build, {profile, phase}, round) {
  const root = roots[build];
  const url = pathToFileURL(join(root,'index.html')).href;
  const context = await browser.newContext({
    offline:true, locale:'ru-RU', permissions:[], serviceWorkers:'block', viewport:{width:1149,height:800},
  });
  const errors = [];
  try {
    await context.addInitScript(() => {
      Object.defineProperty(navigator,'clipboard',{value:{}});
      for (const event of ['copy','cut','paste']) window.addEventListener(event, e => {
        e.preventDefault();
        e.stopImmediatePropagation();
      }, true);
    });
    await context.route('**/*', route => {
      const target = new URL(route.request().url());
      if (target.protocol !== 'file:' || !fileURLToPath(target).startsWith(root+sep)) {
        errors.push('Неожиданный запрос за пределы сборки.');
        return route.abort();
      }
      if (target.search === '?seed') return route.fulfill({contentType:'text/html', body:'<!doctype html><title>Test</title>'});
      return route.continue();
    });
    // Seed on an inert page before starting the timer, without executing the
    // app or warming the formula parser. Each run has its own IndexedDB.
    if (profiles[profile]) {
      const setup = await context.newPage();
      await setup.goto(url + '?seed');
      assert.equal(await setup.title(),'Test');
      await seed(setup, profiles[profile]);
      await setup.close();
    }
    const page = await context.newPage();
    page.on('pageerror', () => errors.push('Ошибка страницы.'));
    page.on('requestfailed', () => errors.push('Ресурс не загружен.'));
    const gate = Promise.withResolvers();
    if (phase === 'validation') await page.exposeFunction('startKey', gate.resolve);
    await page.addInitScript(observe, phase);
    await page.goto(url, {waitUntil:'domcontentloaded'});
    if (phase === 'validation') {
      const timeout = setTimeout(() => gate.reject(Error('Не получен сигнал начала проверки.')), 15000);
      try { await gate.promise; } finally { clearTimeout(timeout); }
    } else await delay(waitAfterReady);
    await page.keyboard.type('x+1');
    await page.waitForFunction(() => window.measurement.complete);
    const data = await page.evaluate(() => {
      const {start, loaded, sent, queued, firstFrame, gap} = window.measurement;
      return {
        start, loaded, sent, queued, firstFrame, gap, checksum:window.measurement.checksum,
        correct:document.querySelector('#source').value === 'x+1' &&
          document.activeElement === document.getElementById('editor') && !document.querySelector('.fw-save').disabled,
        count:document.querySelector('.fw-count').textContent,
      };
    });
    assert.deepEqual(errors, []);
    assert.ok(data.correct, 'Ввод не сохранился или редактор потерял фокус.');
    const n = profiles[profile] ? JSON.parse(profiles[profile]).items.length : 0;
    assert.equal(data.count, n ? 'Мои формулы · ' + n : '');
    const metrics = {
      keySent:data.sent, keyQueue:data.queued, nextFrame:data.firstFrame,
      maxFrameGap:data.gap, library:data.loaded - data.start,
    };
    if (phase === 'validation') metrics.afterChecksum = data.start + data.sent - data.checksum;
    assert.ok(Object.values(metrics).every(Number.isFinite));
    times.push({round, profile, phase, build, metrics});
  } finally { await context.close(); }
}

function median(values) {
  const sorted = values.slice().sort((a,b) => a-b);
  const mid = Math.floor(sorted.length/2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2;
}

const browser = await chromium.launch({headless:true, args:['--disable-background-networking']});
const report = {chromium:browser.version(), builds, rounds, waitAfterReady, units:'ms', summary:{}, times};
try {
  const cases = Object.keys(profiles).flatMap(profile =>
    (profiles[profile] ? ['open','validation'] : ['open']).map(phase => ({profile, phase})));
  for (let i=0; i<rounds; i++) {
    for (let k=0; k<cases.length; k++) {
      const index = (i+k)%cases.length;
      const order = (i+index)%2 ? ['after','before'] : ['before','after'];
      for (const build of order) await trial(browser,build,cases[index],i+1);
    }
  }
  for (const {profile, phase} of cases) {
    const pair = {};
    const rows = times.filter(row => row.profile===profile && row.phase===phase);
    for (const key of Object.keys(rows[0].metrics)) {
      const values = build => rows.filter(r => r.build===build).map(r => r.metrics[key]);
      const before = values('before'), after = values('after');
      pair[key] = {
        before:median(before), after:median(after),
        pairedChange:median(after.map((v,i) => v-before[i])),
      };
    }
    report.summary[profile + '-' + phase] = pair;
  }
  console.log(JSON.stringify(report, null, 2));
} finally { await browser.close(); }
