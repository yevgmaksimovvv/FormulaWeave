// Production bundle and editor, with only the WebView2 host replaced.
// No Office, native clipboard, external navigation, storage or test exports in app.js.
import assert from 'node:assert/strict';
import { mkdir, readdir } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { convertFormula } from '../../src/core/index.js';

const web = resolve(process.argv[2] ?? 'word/.cache/build/web');
const origin = 'https://formulaweave.invalid/';
const resources = new Map((await readdir(web, { recursive: true }))
  .filter(name => /^(?:index\.html|.*\.(?:css|js|woff2|svg|ico|png))$/u.test(name))
  .map(name => [origin + name.split(sep).join('/'), resolve(web, name)]));
assert.ok(!resources.has(origin + 'word-exchange.js'), 'The dedicated converter must not be served to the editor');
const omml = source => convertFormula(source, 'latex', 'omml').text;
const original = '\\frac{\\sqrt{x+1}}{y-2}';
const edited = '\\frac{\\sqrt{r+3}}{y-2}';
const evidence = process.env.FORMULAWEAVE_EVIDENCE;
if (evidence) await mkdir(evidence, { recursive: true });

function installChannel() {
  const channel = new EventTarget();
  channel.requests = [];
  channel.postMessage = item => channel.requests.push(structuredClone(item));
  window.chrome ??= {};
  Object.defineProperty(window.chrome, 'webview', { value: channel });
  const denied = () => { throw Error('Unexpected clipboard use'); };
  Object.defineProperty(navigator, 'clipboard', { value: { readText: denied, writeText: denied } });
  for (const name of ['copy', 'cut', 'paste']) window.addEventListener(name, event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    denied();
  }, true);
}

async function check(browser, width, height, fromCaret = false) {
  const context = await browser.newContext({
    locale: 'ru-RU', offline: true, serviceWorkers: 'block', permissions: [], viewport: { width, height },
  });
  const errors = [];
  try {
    await context.addInitScript(installChannel);
    await context.addInitScript({ path: fileURLToPath(import.meta.resolve('axe-core/axe.min.js')) });
    await context.route('**/*', route => {
      const file = resources.get(route.request().url());
      if (file && route.request().method() === 'GET') return route.fulfill({ path: file });
      errors.push('Unexpected request');
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(request.failure().errorText));
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) errors.push(message.text());
    });
    await page.goto(origin + 'index.html');
    await page.evaluate(() => document.fonts.ready);
    assert.ok(await page.locator('#word-guide').isHidden());
    const read = page.locator('#word-selection');
    const apply = page.locator('#word-insert');
    const source = page.locator('#source');
    const notice = page.locator('#notification');
    let index = 0;

    async function reply(action, fields) {
      await page.waitForFunction(n => window.chrome.webview.requests.length > n, index);
      const request = await page.evaluate(({ n, result }) => {
        const channel = window.chrome.webview;
        const message = channel.requests[n];
        const { id, action, token } = message;
        const data = { version: 1, id, action, windowId: 'w1', documentId: 'd1',
          ...(token ? { previousToken: token } : {}), ...result };
        if (!result.ok) delete data.token;
        channel.dispatchEvent(new MessageEvent('message', { data }));
        return message;
      }, { n: index, result: { ok: true, token: 'test-' + (++index), ...fields } });
      assert.equal(request.action, action);
      assert.equal(typeof request.id, 'string');
      await page.waitForFunction(() => !document.getElementById('word-selection').disabled);
      assert.equal(await page.evaluate(() => window.chrome.webview.requests.length), index);
      return request;
    }

    async function refresh(fields) {
      await read.click();
      const request = await reply('selection', fields);
      assert.equal(request.refresh, true);
    }

    if (fromCaret) {
      await reply('selection', { kind: 'caret' });
      await source.fill('x');
      await apply.click();
      await reply('insert', { kind: 'equation', omml: omml('x') });
      await page.locator('#examples').click();
      await page.getByRole('button', { name: 'Дробь с корнем', exact: true }).click();
      assert.equal(await source.inputValue(), original);
      await apply.click();
      assert.equal(await apply.innerText(), 'Подтвердить замену');
      assert.equal(await page.evaluate(() => window.chrome.webview.requests.length), index);
      await page.locator('#undo').click();
      assert.equal(await source.inputValue(), 'x');
      await source.fill('z');
      await apply.click();
      const request = await reply('replace', { kind: 'equation', omml: omml('z') });
      assert.equal(request.omml, omml('z'));
      assert.equal(request.token, 'test-2');
      await source.fill('w');
      await apply.click();
      await reply('replace', { kind: 'equation', omml: omml('z') });
      assert.ok(await apply.isDisabled());
      assert.equal(await source.inputValue(), 'w');
      assert.match(await notice.innerText(), /проверьте документ/);
      await refresh({ kind: 'caret' });
    assert.match(await page.locator('#word-target').innerText(), /Вставить 1 формулу у курсора/);
      const operator = 'u\\ast z';
      await source.fill(operator);
      await apply.click();
      const math = omml(operator);
      const star = await reply('insert', { kind: 'equation', omml: math.replace('∗', '*') });
      assert.equal(star.omml, math);
      assert.match(await notice.innerText(), /∗ как \*/);
      assert.equal(await source.inputValue(), operator);
      assert.equal(await apply.innerText(), 'Применить в Word');

      const stacked = String.raw`\sum_{\substack{t\\w}}^m a`;
      await source.fill(stacked);
      await page.keyboard.press('Alt+1');
      const selected = await page.locator('#editor').evaluate(field => {
        for (let i = 0; i < field.lastOffset; i++) {
          if (field.getValue([i, i + 1], 'latex') !== 'w') continue;
          field.selection = { ranges: [[i, i + 1]], direction: 'forward' };
          return field.getValue(field.selection, 'latex');
        }
      });
      assert.equal(selected, 'w');
      await page.keyboard.press('Backspace');
      assert.ok(await apply.isDisabled());
      assert.match(await page.locator('#warning').innerText(), /строку 2/);
      assert.equal(await page.evaluate(() => window.chrome.webview.requests.length), index);
      await page.keyboard.press('h');
      assert.ok(await apply.isEnabled());
      await apply.click();
      assert.equal(await apply.innerText(), 'Подтвердить замену');
      await apply.click();
      const filled = omml(stacked.replace('w', 'h'));
      const repaired = await reply('replace', { kind: 'equation', omml: filled });
      assert.equal(repaired.omml, filled);
      assert.match(repaired.omml, /<m:sub><m:eqArr>.*<\/m:e><m:e>.*<\/m:eqArr><\/m:sub>/);

      await source.fill(operator);
      await page.evaluate(() => window.chrome.webview.dispatchEvent(new MessageEvent('message', {
        data: { action: 'tools.invalidated' },
      })));
      assert.ok(await apply.isDisabled());
      assert.equal(await source.inputValue(), operator);
      await refresh({ kind: 'caret' });
    assert.match(await page.locator('#word-target').innerText(), /Вставить 1 формулу у курсора/);
      assert.equal(await source.inputValue(), operator);
      assert.ok(await apply.isEnabled());
      assert.deepEqual(errors, []);
      console.log('Word editor: fresh insertion, example confirmation, linked edit, stale result rejected.');
      return;
    }

    const first = await reply('selection', { kind: 'equation', omml: omml(original) });
    assert.equal(await page.getByRole('button', { name: 'Применить в Word', exact: true })
      .and(page.locator('#word-insert')).innerText(), 'Применить в Word');
    assert.deepEqual(Object.keys(first).sort(), ['action', 'id', 'version']);
    assert.equal(await source.inputValue(), original);
    assert.equal(await apply.innerText(), 'Применить в Word');
    assert.ok(await apply.isEnabled());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const violations = await page.evaluate(async () => (await axe.run(document, { preload: false,
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    })).violations.map(v => v.id));
    assert.deepEqual(violations, []);
    if (evidence) await page.screenshot({ path: resolve(evidence, 'word-' + width + '.png'), fullPage: true });

    await page.locator('#original').click();
    assert.equal(await source.inputValue(), omml(original));
    await page.locator('#format').selectOption('latex');
    await source.fill('\\frac{x}{}');
    assert.ok(await apply.isDisabled());
    await source.fill(edited);
    await apply.click();
    assert.ok(await apply.isDisabled());
    const edit = await reply('replace', { kind: 'equation', omml: omml(edited) });
    assert.equal(edit.omml, omml(edited));
    assert.equal(edit.token, 'test-1');
    assert.equal(edit.replaceText, undefined);
    assert.equal(await source.inputValue(), edited);
    assert.match(await notice.innerText(), /Замена/);

    await refresh({ kind: 'unsupported', reason: 'Курсор стоит на границе формулы.' });
    assert.match(await notice.innerText(), /границе/);
    assert.ok(await apply.isDisabled());
    await refresh({ kind: 'equation', omml: '<bad' });
    assert.ok(await apply.isDisabled());
    assert.equal(await source.inputValue(), edited);
    await refresh({ kind: 'text', text: '\\input{file}' });
    assert.match(await notice.innerText(), /Черновик сохранён/);
    assert.equal(await source.inputValue(), edited);
    assert.ok(await apply.isDisabled());
    await source.fill('q');
    await apply.click();
    assert.equal(await apply.innerText(), 'Подтвердить замену');
    await source.fill('r');
    assert.match(await page.locator('#word-target').innerText(), /Заменить текст одной формулой/);
    assert.equal(await apply.innerText(), 'Применить в Word');
    await apply.click();
    await apply.click();
    const text = await reply('replace', { ok: false, error: 'Документ или выделение изменилось.' });
    assert.equal(text.replaceText, true);
    assert.equal(text.omml, omml('r'));
    assert.ok(await apply.isDisabled());
    assert.equal(await source.inputValue(), 'r');
    assert.match(await notice.innerText(), /изменилось/);

    await refresh({ kind: 'caret' });
    assert.match(await page.locator('#word-target').innerText(), /Вставить 1 формулу у курсора/);
    assert.equal(await apply.innerText(), 'Применить в Word');
    await apply.click();
    const inserted = await reply('insert', { kind: 'equation', omml: omml('r') });
    assert.equal(inserted.omml, omml('r'));
    assert.equal(inserted.replaceText, undefined);
    assert.equal(await apply.innerText(), 'Применить в Word');

    await read.click();
    await source.fill('s');
    await reply('selection', { kind: 'equation', omml: omml(original) });
    assert.equal(await source.inputValue(), 's');
    assert.ok(await apply.isDisabled());
    assert.match(await notice.innerText(), /Черновик изменился/);
    await refresh({ kind: 'equation', omml: omml(original) });
    assert.equal(await source.inputValue(), original);
    await page.locator('#undo').click();
    assert.equal(await source.inputValue(), 's');
    await apply.click();
    assert.equal(await apply.innerText(), 'Подтвердить замену');
    assert.equal(await page.evaluate(() => window.chrome.webview.requests.length), index);
    assert.deepEqual(errors, []);
    const selected = c => ({kind:'equation', omml:omml(c), equationId:c.repeat(32)});
    const notify = action => page.evaluate(action => window.chrome.webview.dispatchEvent(
      new MessageEvent('message',{data:{action}})), action);
    const next = page.locator('#word-next');
    const previous = page.locator('#word-previous');
    await refresh(selected('a'));
    assert.ok(await next.isHidden());
    await notify('navigation.available');
    await notify('editor.quick');
    await reply('selection',selected('a'));
    await page.setViewportSize({width:320,height});
    await next.waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),320);
    for (const [command,button,letter] of [['previous',previous,'a'],['next',next,'b'],
      ['next',next,'c'],['next',next,'c'],['previous',previous,'b']]) {
      const boundary = (command === 'previous' && letter === 'a') ||
        (command === 'next' && await source.inputValue() === 'c');
      await button.focus();
      await page.keyboard.press('Enter');
      const sent = await reply(command,{...selected(letter),...(boundary ? {boundary:true} : {})});
      assert.ok(sent.token && !sent.omml);
      assert.equal(await source.inputValue(),letter);
    }
    await source.fill('q');
    await source.press('Escape');
    const returned = await reply('return',selected('b'));
    assert.ok(returned.token && !returned.omml);
    assert.equal(await source.inputValue(),'q');
    await page.keyboard.press('Alt+1');
    assert.equal(await page.evaluate(() => document.activeElement.id),'editor');
    await page.keyboard.press('Escape');
    const fromField = await reply('return',selected('b'));
    assert.notEqual(fromField.token,returned.token);
    assert.equal(await source.inputValue(),'q');
    assert.deepEqual(errors,[]);
    console.log('Word panel 320: keyboard, Enter, both boundaries, Escape and dirty draft OK.');
    console.log('Word editor ' + width + 'x' + height + ': import, export, confirmation, stale responses, undo and axe OK.');
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ headless: true });
try {
  await check(browser, 1140, 800);
  await check(browser, 640, 480);
  await check(browser, 1140, 800, true);
} finally {
  await browser.close();
}
