import { checkCopy } from './navigator.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { strToU8, unzipSync } from 'fflate';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import { fraction as fractionTree, row, style, symbol } from '../../src/core/tree.js';
import { demoDocx, openDocx } from '../../src/docx/index.js';
import { basic, formula, fraction, main, p, run, sample, xmlText } from './fixtures.js';
import { writerBrowser } from './writer-browser.mjs';

const evidence = process.env.FORMULAWEAVE_DOCX_EVIDENCE;
const dist = resolve('dist');
const origin = 'https://formulaweave.invalid';
const report = { checks: [], accessibility: [], widths: [], notifications: [] };
const requested = [];
const errors = [];
const browser = await chromium.launch({ headless: true });

function installMocks(host) {
  for (const type of ['copy', 'cut', 'paste']) window.addEventListener(type, event => {
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  Object.defineProperty(navigator, 'clipboard', { value: {} });
  if (!host) return;
  window.Worker = class {
    constructor() { window.fileTest.attemptedWorker = true; throw Error('Unexpected Worker in Word'); }
  };
  const mock = window.fileTest = { mode: 'new', prompts: [], writes: 0, closed: 0, aborted: 0, bytes: [] };
  window.showSaveFilePicker = async options => {
    mock.prompts.push(options);
    if (mock.mode === 'cancel') throw new DOMException('Cancel', 'AbortError');
    const name = mock.mode === 'extension' ? 'wrong.txt' : options.suggestedName;
    let calls = 0;
    let file = new File(mock.mode === 'existing' ? ['existing'] : [], name);
    return {
      async getFile() {
        if (mock.mode === 'before' || mock.mode === 'after' && file.size)
          throw new DOMException('private-path', 'AbortError');
        if (mock.mode === 'changed' && ++calls > 1) return new File(['changed'], name);
        return file;
      },
      async createWritable() {
        mock.writes++;
        let pending;
        return {
          async write(bytes) {
            if (mock.mode === 'error') throw new DOMException('Write failed', 'NotAllowedError');
            pending = bytes;
          },
          async close() {
            mock.closed++;
            mock.bytes = Array.from(pending);
            file = new File([pending], name);
          },
          async abort() { mock.aborted++; },
        };
      },
    };
  };
}

async function idle(page, viewOnly = false) {
  const panel = viewOnly ? '#dw-document' : '#docx';
  await page.locator(panel + ':not([aria-busy=true])').waitFor({ state: 'attached' });
}

async function start(width = 1366, height = 860, dpr = 1, host = false) {
  const ctx = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: dpr, locale: 'ru-RU', offline: true,
    permissions: [], serviceWorkers: 'block', acceptDownloads: true,
  });
  await ctx.addInitScript(installMocks, host);
  await ctx.addInitScript({ path: fileURLToPath(import.meta.resolve('axe-core/axe.min.js')) });
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url());
    const local = host ? url.origin === origin : url.protocol === 'file:';
    const path = local && (host ? resolve(dist, decodeURIComponent(url.pathname.slice(1))) : fileURLToPath(url));
    if (!path || !path.startsWith(dist + sep)) {
      errors.push('Неожиданный запрос ' + url.href);
      return route.abort();
    }
    requested.push(path.slice(dist.length + 1));
    return host ? route.fulfill({ path }) : route.continue();
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', req => errors.push(req.url() + ' ' + req.failure()?.errorText));
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) errors.push(message.text());
  });
  if (host) page.on('download', () => errors.push('В панели Word началась автоматическая загрузка.'));
  await page.goto(host ? origin + '/index.html' : pathToFileURL(resolve(dist, 'index.html')).href);
  await page.locator('#editor').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const dw = id => page.locator('#dw-' + id);
  const name = key => page.locator(`#dw-filters [name="${key}"]`);
  const click = async id => {
    await dw(id).click();
    await idle(page, id === 'all');
  };
  const nav = id => page.locator(`#navigation [aria-controls="${id === 'editor' ? 'editorPanel' : id}"]`).click();
  const upload = (buffer, filename = 'Проверка.docx') => dw('file').setInputFiles({
    name: filename, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: Buffer.from(buffer),
  });
  async function snapshot(id, axe = true) {
    await page.mouse.move(1, 1);
    await page.evaluate(() => document.fonts.ready);
    if (axe) {
      const results = await page.evaluate(async () => {
        const run = await window.axe.run(document, { preload: false, runOnly: { type: 'tag',
          values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
        return {
          violations: run.violations.map(v => [v.id, v.nodes.map(n => [n.target, n.failureSummary])]),
          incomplete: run.incomplete.map(v => v.id), passed: run.passes.length,
        };
      });
      report.accessibility.push({ id, ...results });
      assert.deepEqual(results.violations, [], 'axe ' + id);
    }
    if (evidence) {
      await page.screenshot({ path: resolve(evidence, id + '.png'), fullPage: true });
      await writeFile(resolve(evidence, id + '.txt'), await page.locator('body').ariaSnapshot());
    }
  }
  async function download(id = 'save') {
    const [item] = await Promise.all([page.waitForEvent('download'), click(id)]);
    assert.match(item.suggestedFilename(), /\.docx$/i);
    const chunks = [];
    for await (const chunk of await item.createReadStream()) chunks.push(chunk);
    return { bytes: Buffer.concat(chunks), name: item.suggestedFilename() };
  }
  const done = async label => {
    await ctx.close();
    assert.deepEqual(errors, []);
    report.checks.push(label);
    console.log(label + ' OK');
  };
  await nav('docx');
  return { page, dw, name, click, nav, upload, download, snapshot, done };
}

async function batch() {
  const { page, dw, click, name, snapshot, download, done } = await start();
  await snapshot('start');
  await dw('demo').focus();
  await page.keyboard.press('Enter');
  await dw('document').waitFor();
  await idle(page);
  assert.equal(await dw('count').innerText(), 'Найдено 4 из 6 формул');
  assert.equal(await dw('apply').isDisabled(), true);
  assert.deepEqual(await name('sectionId').locator('option').allTextContents(),
    ['Все разделы', 'Расчёт · с абзаца 1', 'Расчёт · с абзаца 9']);
  await dw('all').focus();
  await page.keyboard.press('Space');
  await idle(page);
  assert.equal(await dw('apply').innerText(), 'Применить 4 замены');
  assert.equal(await dw('save').isDisabled(), true);
  assert.equal(await page.locator('.dw-row .dw-removed').count(), 4);
  assert.equal(await page.locator('.dw-row .dw-added').count(), 4);
  const description = await page.locator('.dw-row math').nth(1).getAttribute('aria-label');
  assert.match(description, /После.*Знаменатель\. тау\. Конец знаменателя/);
  // axe leaves some one-letter MathML tokens for manual contrast review.
  // Calculate the rendered foreground/background ratios for both highlights.
  report.contrast = await page.locator('.dw-removed, .dw-added').evaluateAll(nodes => {
    function luminance(rgb) {
      const [r, g, b] = rgb.match(/\d+/g).slice(0, 3).map(n => {
        const c = Number(n) / 255;
        return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
      });
      return .2126 * r + .7152 * g + .0722 * b;
    }
    return nodes.map(node => {
      const style = getComputedStyle(node);
      const fg = luminance(style.color);
      const bg = luminance(style.backgroundColor);
      return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
    });
  });
  assert.ok(report.contrast.length === 8 && report.contrast.every(ratio => ratio >= 4.5));
  const snapshotTree = await dw('rows').ariaSnapshot();
  assert.match(snapshotTree, /Формула \(1\).*Абзац 3/);
  await snapshot('four-of-six');
  assert.equal(await page.getByRole('button', { name: 'Сохранить копию DOCX', exact: true })
    .and(page.locator('#dw-save')).innerText(), 'Сохранить копию DOCX');
  const first = page.locator('.dw-check input').first();
  await first.uncheck();
  await idle(page);
  assert.equal(await dw('all').evaluate(input => input.indeterminate), true);
  assert.equal(await dw('apply').innerText(), 'Применить 3 замены');
  await first.check();
  await idle(page);
  await dw('apply').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement.id === 'dw-save');
  assert.match(await dw('copy').innerText(), /изменено формул — 4$/);
  await snapshot('after');
  await page.keyboard.press('Control+z');
  await idle(page);
  assert.equal(await dw('save').isEnabled(), true);
  assert.match(await dw('copy').innerText(), /изменено формул — 0$/);
  const initial = await download();
  assert.deepEqual(unzipSync(initial.bytes), unzipSync(demoDocx()));
  await dw('redo').focus();
  await page.keyboard.press('Control+y');
  await idle(page);
  assert.match(await dw('count').innerText(), /4/);
  assert.match(await dw('copy').innerText(), /изменено формул — 4$/);
  const result = await download();
  assert.equal(result.name, 'Период и температура — копия.docx');
  const expected = unzipSync(demoDocx());
  const old = xmlText(demoDocx());
  const split = old.indexOf('Температуру');
  expected[main] = strToU8(old.slice(0, split).replaceAll('<m:den>' + run('T'), '<m:den>' + run('τ')) + old.slice(split));
  assert.deepEqual(unzipSync(result.bytes), expected);
  const reopened = openDocx(result.bytes);
  assert.deepEqual(reopened.search({ role: 'denominator', symbol: 'τ' }).map(h => h.number), ['1', '2', '3', '4']);
  assert.deepEqual(reopened.search({ role: 'denominator', symbol: 'T' }).map(h => h.number), ['5']);
  await done('Четыре из шести, клавиатура и проверка копии');
}

async function individual() {
  const { page, dw, click, nav, download, snapshot, done } = await start(1120, 780);
  await click('demo');
  await page.locator('.dw-edit').first().click();
  await idle(page);
  const source = page.locator('#source');
  assert.equal(await source.inputValue(), String.raw`\nu=\frac{1}{T}`);
  const latex = String.raw`\frac{\sqrt{x+1}}{y-3}`;
  await source.fill(latex);
  await click('return');
  await dw('dialog').waitFor();
  assert.equal(await dw('dialog').locator('math').count(), 2);
  await snapshot('compare');
  await page.keyboard.press('Escape');
  await source.waitFor();
  assert.equal(await source.inputValue(), latex);
  await click('return');
  await click('confirm');
  await dw('dialog').waitFor({ state: 'hidden' });
  assert.equal(await dw('rows').locator('.dw-row').count(), 1);
  assert.match(await dw('copy').innerText(), /изменено формул — 1$/);
  const result = openDocx((await download()).bytes);
  const expression = result.search({ number: 1 })[0];
  assert.deepEqual(parseFormula(expression.omml).tree, parseFormula(latex, 'latex').tree);
  assert.equal(result.search({ field: 'SEQ' }).length, 6);
  await click('undo');
  await idle(page);
  assert.match(await dw('copy').innerText(), /изменено формул — 0$/);
  await page.locator('.dw-edit').first().click();
  await idle(page);
  await source.fill('a+b');
  await nav('docx');
  await click('all');
  await click('apply');
  await nav('editor');
  await click('return');
  assert.match(await dw('alert').innerText(), /изменилась/);
  assert.equal(await dw('dialog').isVisible(), false);
  assert.equal(openDocx((await download()).bytes).search({ symbol: 'τ' }).length, 4);
  await done('Одна формула, возврат, устаревшие правки');
}

async function structure() {
  const { page, dw, click, upload, name, snapshot, download, done } = await start(1060, 740);
  const doc = sample(basic, { related: [['header', 'hdr', basic, 'top.xml']], strict: true });
  await upload(doc);
  await dw('document').waitFor();
  await page.locator('[data-mode=fragment]').click();
  await name('find').fill('x+1');
  await name('role').selectOption('numerator');
  await page.locator('#dw-advanced summary').click();
  await name('shape').selectOption('fraction');
  await name('place').selectOption('header');
  await idle(page);
  assert.equal(await page.locator('.dw-row').count(), 1);
  assert.match(await dw('rows').innerText(), /Верхний колонтитул/);
  await page.locator('.dw-detail summary').click();
  await snapshot('strict-fragment');
  await page.locator('.dw-fragment').click();
  await idle(page);
  const source = page.locator('#source');
  assert.equal(await source.inputValue(), 'x+1');
  await source.fill('z+2');
  await click('return');
  await click('confirm');
  const result = (await download()).bytes;
  const opened = openDocx(result);
  assert.equal(opened.search({ story: 'header', fragment: 'z+2' }).length, 1);
  assert.equal(opened.search({ story: 'header', symbol: 'y', role: 'denominator' }).length, 1);
  assert.equal(xmlText(result), xmlText(doc));
  await done('Фрагмент по структуре в колонтитуле Strict');
}

async function allNumberLocations() {
  const { page, dw, click, upload, download, done } = await start();
  const heading = label => p('<w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>'+label+'</w:t></w:r>');
  function equation(id, chapter, value, mark=true) {
    const key='FWEqu'+String(id).padStart(32,'0');
    const code='SEQ FormulaWeaveH1R \\r '+value+' \\# &quot;\''+chapter+'.\'0&quot;';
    return p(formula(run('x'))+'<w:r><w:t xml:space="preserve"> (</w:t></w:r>'+
      (mark?'<w:bookmarkStart w:id="'+id+'" w:name="'+key+'"/>':'')+
      '<w:fldSimple w:instr="'+code+'"><w:r><w:t>'+chapter+'.'+value+'</w:t></w:r></w:fldSimple>'+
      (mark?'<w:bookmarkEnd w:id="'+id+'"/>':'')+'<w:r><w:t>)</w:t></w:r>');
  }
  const link=p('<w:r><w:t>См. (</w:t></w:r><w:bookmarkStart w:id="6" w:name="FWRef'+'b'.repeat(32)+'"/>'+
    '<w:fldSimple w:instr="REF FWEqu'+'5'.padStart(32,'0')+' \\h"><w:r><w:t>2.2</w:t></w:r></w:fldSimple>'+
    '<w:bookmarkEnd w:id="6"/><w:r><w:t>)</w:t></w:r>');
  const original=sample(heading('Метод')+equation(1,1,1)+equation(2,1,3)+equation(3,1,3)+
    heading('Метод')+equation(4,2,1)+equation(5,2,2,false)+link);
  await upload(original);
  await dw('document').waitFor();
  await idle(page);
  await click('diagnose');
  const expected={gap:['o4','o1','o3'],duplicate:['o6','o3','o5'],missing:['o10','o9'],broken:['o11','o9']};
  const rows=dw('findings').locator('article');
  assert.equal(await rows.count(),Object.keys(expected).length);
  for (const [code,ids] of Object.entries(expected)) {
    const article=dw('findings').locator('[data-code="'+code+'"]');
    const jumps=article.locator('.dw-source,.dw-target');
    assert.equal(await jumps.count(),ids.length,code);
    for(const [i,id] of ids.entries()) {
      await jumps.nth(i).click();
      await idle(page);
      assert.equal(await dw('located').getAttribute('data-id'),id);
      assert.ok(await dw('located').isVisible());
    }
  }
  assert.equal(await dw('undo').isEnabled(),false);
  assert.deepEqual(unzipSync((await download()).bytes),unzipSync(original));
  await done('Две главы, повреждённая закладка, пропуск, повтор и все переходы отчёта');
}

async function numberReport() {
  const { page, dw, name, click, upload, download, done } = await start();
  const body = [1, 3, 3].map((number, i) => {
    const key = 'FWEqu' + String(i + 1).padStart(32, '0');
    return p(formula(run('x')) + '<w:r><w:t xml:space="preserve"> (</w:t></w:r>' +
      '<w:bookmarkStart w:id="' + i + '" w:name="' + key + '"/>' +
      '<w:fldSimple w:instr=" SEQ FormulaWeave "><w:r><w:t>' + number + '</w:t></w:r></w:fldSimple>' +
      '<w:bookmarkEnd w:id="' + i + '"/><w:r><w:t>)</w:t></w:r>');
  }).join('');
  await upload(sample(body));
  await dw('document').waitFor();
  await idle(page);
  await name('find').fill('x');
  await name('replace').fill('r');
  await idle(page);
  const selected = dw('rows').locator('.dw-check input').first();
  await selected.check();
  await idle(page);
  assert.equal(await dw('apply').isEnabled(), true);
  await click('diagnose');
  const gaps = dw('findings').locator('[data-code="gap"]');
  const duplicates = dw('findings').locator('[data-code="duplicate"]');
  assert.equal(await gaps.count(), 1);
  const count = await duplicates.count();
  assert.ok(count > 0);
  const visited = new Set();
  for (const selector of ['.dw-source', '.dw-target']) {
    const jump = duplicates.first().locator(selector).first();
    const id = await jump.getAttribute('data-id');
    assert.ok(id);
    await jump.click();
    await idle(page);
    assert.equal(await dw('located').getAttribute('data-id'), id);
    assert.equal(await dw('located').isVisible(), true);
    visited.add(id);
  }
  assert.equal(visited.size, 2);
  await gaps.locator('.dw-exclude').click();
  assert.equal(await gaps.count(), 0);
  await duplicates.first().locator('.dw-exclude').click();
  assert.equal(await duplicates.count(), count - 1);
  await click('diagnose');
  await click('diagnose');
  assert.equal(await gaps.count(), 0);
  await click('restore-findings');
  assert.equal(await gaps.count(), 1);
  assert.equal(await duplicates.count(), count);
  await gaps.locator('.dw-exclude').click();
  assert.equal(await dw('undo').isEnabled(), false);
  assert.equal(await selected.isChecked(), true);
  assert.equal(await dw('apply').innerText(), 'Применить 1 замену');
  await click('apply');
  assert.equal(await dw('report').isVisible(), false);
  await click('diagnose');
  assert.equal(await gaps.count(), 1);
  assert.equal(await dw('restore-findings').isVisible(), false);
  const { bytes } = await download();
  assert.equal(openDocx(bytes).search({ symbol: 'r' }).length, 1);
  assert.equal((xmlText(bytes).match(/SEQ FormulaWeave/g) ?? []).length, 3);
  await done('Проверка номеров, переходы и исключения с сохранением плана замены');
}

async function notation() {
  const { page, dw, name, click, upload, download, done } = await start();
  const part = (a, b) => p(formula(fraction(run(a), run(b))));
  const body = b => part('1', b) + part('1', 'T') + part('1 ', b) +
    part('1', 'Т') + part('1', 'τ') + part('T', '1');
  const original = sample(body('T'));
  await upload(original);
  await dw('document').waitFor();
  await idle(page);
  const group = name('notationGroup');
  const blocked = async () => assert.ok(await dw('apply').isHidden() || await dw('apply').isDisabled());
  await dw('filters').locator('[data-mode=repeats]').click();
  await idle(page);
  await group.selectOption({ index: 1 });
  await idle(page);
  assert.equal(await dw('rows').locator('.dw-row').count(), 3);
  await blocked();
  await dw('filters').locator('[data-mode=symbols]').click();
  await idle(page);
  await blocked();
  const labels = await group.locator('option').allTextContents();
  assert.ok(labels.some(label => label.includes('Т')));
  assert.ok(labels.some(label => label.includes('τ')));
  const denominator = labels.findIndex(label => label.includes('T') && /знаменател/i.test(label));
  assert.ok(denominator > 0);
  await group.selectOption({ index: denominator });
  await idle(page);
  await name('replace').fill('Z');
  await idle(page);
  assert.equal(await dw('rows').locator('.dw-row').count(), 3);
  await click('all');
  await dw('rows').locator('.dw-check input').nth(1).uncheck();
  await idle(page);
  assert.equal(await dw('rows').locator('.dw-added').count(), 2);
  await click('apply');
  const saved = (await download()).bytes;
  assert.equal(xmlText(saved), xmlText(sample(body('Z'))));
  assert.equal(openDocx(saved).search({ symbol: 'Z', role: 'denominator' }).length, 2);
  await click('undo');
  assert.deepEqual(unzipSync((await download()).bytes), unzipSync(original));
  await done('Повтор дроби, алфавит, роль, исключение и отмена группы');
}

async function selection() {
  const { page, dw, name, click, upload, download, snapshot, done } = await start(930, 730);
  const math = formula(fraction(run('1'), run('x+x')));
  const extra = p(formula(run('xx+𝑥')));
  await upload(sample(p(math) + extra + basic.repeat(13)));
  await dw('document').waitFor();
  await name('find').fill('x');
  await name('replace').fill('r');
  await page.locator('#dw-advanced summary').click();
  await name('similar').check();
  await name('includeSkipped').check();
  await idle(page);
  assert.equal(await page.locator('.dw-row').count(), 12);
  await page.locator('#dw-page button').last().click();
  await idle(page);
  assert.equal(await page.locator('.dw-row').count(), 3);
  await click('all');
  assert.equal(await dw('apply').innerText(), 'Применить 15 замен');
  await click('all');
  await page.locator('#dw-page button').first().click();
  await name('role').selectOption('denominator');
  await page.locator('.dw-detail input').nth(1).check();
  await idle(page);
  assert.equal(await dw('apply').innerText(), 'Применить 1 замену');
  await snapshot('one-match');
  await click('apply');
  const copy = await download();
  assert.ok(xmlText(copy.bytes).includes('x+r'));
  assert.ok(xmlText(copy.bytes).includes('xx+𝑥'));
  await done('Постраничный поиск и одно из двух одинаковых вхождений');
}

async function switchFile() {
  const { page, dw, name, click, nav, upload, download, done } = await start();
  await click('demo');
  await click('all');
  await page.locator('.dw-edit').first().click();
  await idle(page);
  await page.locator('#source').fill('x+y');
  await click('return');
  await click('cancel');
  await nav('docx');
  assert.equal(await dw('apply').isEnabled(), true);
  await click('apply');
  assert.equal(openDocx((await download()).bytes).search({ symbol: 'τ' }).length, 4);
  await click('undo');

  // A file read resolves only after a newer file and search have won.
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name !== 'slow.docx') return read.call(this);
      const bytes = await read.call(this);
      await new Promise(resolve => { window.finishRead = resolve; });
      return bytes;
    };
  });
  await upload(sample(basic.repeat(3)), 'slow.docx');
  await page.waitForFunction(() => !!window.finishRead);
  await click('all');
  await upload(demoDocx(), 'current.docx');
  await click('confirm');
  assert.equal(await dw('apply').isDisabled(), true);
  await name('find').fill('T');
  await name('role').selectOption('denominator');
  await name('replace').fill('Z');
  await click('all');
  await page.evaluate(() => window.finishRead());
  assert.equal(await dw('name').textContent(), 'current.docx');
  assert.equal(await dw('apply').innerText(), 'Применить 5 замен');
  await click('apply');
  const copy = openDocx((await download()).bytes);
  assert.equal(copy.search({ role: 'denominator', symbol: 'Z' }).length, 5);
  assert.equal(copy.search({ role: 'subscript', symbol: 'T' }).length, 1);
  await done('Отмена одиночной замены, смена файла при поиске и позднее чтение');
}

async function failures() {
  const { page, dw, click, name, upload, snapshot, done } = await start(980, 710);
  await upload(Buffer.from('bad archive'));
  await dw('alert').waitFor();
  assert.match(await dw('alert').innerText(), /ZIP/);
  await click('demo');
  await click('all');
  await name('replace').fill('xy');
  await idle(page);
  assert.equal(await dw('apply').isDisabled(), true);
  await name('replace').fill('τ');
  await click('apply');
  await click('example');
  await dw('dialog').waitFor();
  await click('cancel');
  assert.equal(await dw('undo').isEnabled(), true);
  const secured = sample(basic, { related: [['settings', 'settings', '<w:trackRevisions/>']] });
  await upload(secured, '<b>текст</b>.docx');
  await click('confirm');
  await dw('reason').waitFor();
  assert.equal(await dw('name').locator('b').count(), 0);
  assert.match(await dw('reason').innerText(), /исправлений/);
  await name('find').fill('x');
  await idle(page);
  assert.equal(await dw('all').isDisabled(), true);
  assert.equal(await dw('save').isDisabled(), true);
  await snapshot('read-only');
  await upload(Buffer.from('corrupt'));
  await dw('alert').waitFor();
  assert.match(await dw('reason').innerText(), /исправлений/);
  await done('Повреждение, блокировка, сохранность текущего документа');
}

async function filters() {
  const { page, dw, name, click, upload, download, done } = await start(970, 710);
  await upload(demoDocx(), 'Пользовательский пример.docx');
  await dw('document').waitFor();
  await idle(page);
  assert.equal(await name('find').inputValue(), '');
  assert.equal(await name('replace').inputValue(), '');
  assert.equal(await page.locator('.dw-row').count(), 6);
  await name('find').fill('T');
  await name('replace').fill('τ');
  await name('role').selectOption('denominator');
  await idle(page);
  assert.equal(await page.locator('.dw-row').count(), 5);
  await name('within').check();
  await idle(page);
  assert.equal(await page.locator('.dw-row').count(), 6);
  await name('within').uncheck();
  await name('sectionId').selectOption({ index: 1 });
  await idle(page);
  assert.equal(await page.locator('.dw-row').count(), 4);
  await page.locator('#dw-advanced summary').click();
  await name('place').selectOption('table');
  await name('number').fill('4');
  await idle(page);
  assert.equal(await page.locator('.dw-row').count(), 1);
  await click('all');
  await click('apply');
  const result = openDocx((await download()).bytes);
  assert.deepEqual(result.search({ symbol: 'τ' }).map(hit => hit.number), ['4']);
  await click('continue');
  await page.locator('#dw-advanced summary').click();
  await name('kind').selectOption('field');
  await idle(page);
  assert.equal(await page.locator('.dw-row').count(), 7);
  await name('find').fill('REF');
  await idle(page);
  assert.equal(await page.locator('.dw-row').count(), 1);
  assert.equal(await dw('apply').isVisible(), false);
  await done('Свой DOCX без предустановок, роль, таблица, SEQ и REF');
}

async function longFormula() {
  const { page, dw, upload, done } = await start(320, 640);
  await upload(sample(p(formula(run('x+'.repeat(64) + 'y')))), 'Протяжённое название '.repeat(5) + '.docx');
  await dw('document').waitFor();
  await page.locator('.dw-math[tabindex="0"]').waitFor();
  await page.locator('.dw-math').focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.dw-math').scrollLeft > 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await done('Длинная формула доступна с клавиатуры без расширения страницы');
}

async function single() {
  const { page, dw, nav, click, download, snapshot, done } = await start(400, 800);
  await nav('editor');
  const tex = String.raw`\frac{\sqrt{y+4}}{t-3}`;
  await page.locator('#source').fill(tex);
  await nav('docx');
  await click('single');
  await snapshot('standalone');
  const { bytes, name } = await download('confirm');
  assert.equal(name, 'Формула.docx');
  const result = openDocx(bytes);
  assert.equal(result.objects.length, 1);
  assert.deepEqual(parseFormula(result.objects[0].omml).tree, parseFormula(tex).tree);
  assert.equal(await dw('document').isVisible(), false);
  await done('Отдельное уравнение редактора');
}

async function unitsAndFormatting() {
  const { page, dw, nav, click, upload, download, snapshot, done } = await start(1120, 800);
  const source = page.locator('#source');
  const field = page.locator('#editor');
  const input = String.raw`\displaystyle M=\frac{42\,\mathrm{kg}}{t}`;
  await nav('editor');
  await source.fill(input);
  assert.equal(await source.inputValue(), input);
  assert.match(await page.locator('#warning').innerText(), /размера или интервала/);
  assert.deepEqual(await field.evaluate(f => f.errors), []);
  await nav('docx');
  await click('single');
  assert.equal(await dw('confirm').innerText(), 'Сохранить DOCX');
  assert.match(await dw('dialog-body').innerText(), /размера или интервала/);
  await snapshot('units-and-layout');
  const first = (await download('confirm')).bytes;
  const before = openDocx(first);
  assert.equal(before.search({ text: 'kg', role: 'numerator' }).length, 1);
  assert.equal(before.search({ symbol: 't', role: 'denominator' }).length, 1);
  await upload(first);
  await dw('document').waitFor();
  await page.locator('.dw-edit').first().click();
  await idle(page);
  await page.keyboard.press('Alt+1');
  const picked = await field.evaluate(f => {
    for (let i = 0; i < f.lastOffset; i++) {
      if (f.getValue([i, i + 1], 'latex') !== 't') continue;
      f.selection = { ranges: [[i, i + 1]], direction: 'forward' };
      return f.getValue(f.selection, 'latex');
    }
  });
  assert.equal(picked, 't');
  await page.keyboard.press('v');
  assert.deepEqual(await field.evaluate(f => f.errors), []);
  assert.match(await source.inputValue(), /\{v\}/);
  await click('return');
  assert.equal(await dw('dialog-title').innerText(), 'Замена формулы');
  await click('confirm');
  const edited = (await download()).bytes;
  // Whole-formula replacement can repeat namespace declarations on the
  // outer nodes. Compare the raw numerator and the complete generated OMML.
  const numerator = bytes => xmlText(bytes).match(/<m:num>.*?<\/m:num>/)?.[0];
  assert.ok(numerator(first));
  assert.equal(numerator(edited), numerator(first));
  const updated = openDocx(edited);
  assert.equal(updated.search({ symbol: 'v', role: 'denominator' }).length, 1);
  const saved = parseFormula(updated.objects[0].omml, 'omml');
  assert.deepEqual(saved.warnings, []);
  assert.deepEqual(serializeFormula(saved.tree, 'omml'), {
    text: before.objects[0].omml.replace('<m:t>t</m:t>', '<m:t>v</m:t>'), warnings: [],
  });
  await click('undo');
  assert.equal(xmlText((await download()).bytes), xmlText(first));
  await done('Прямые буквы в числителе, снятие размера, повторная правка знаменателя и отмена');
}

async function styledDownloads() {
  const { page, dw, nav, click, download, snapshot, done } = await start(960, 760);
  const source = page.locator('#source');
  const tex = String.raw;
  const colored = s => style(symbol(s), 'bold', '#245BBC');
  const fraction = fractionTree(row(['a', '+', 'b'].map(colored)), colored('c'));
  const latex = tex`\textcolor[HTML]{245BBC}{\mathbf{\frac{a+b}{c}}}`;
  const mathml = '<math xmlns="http://www.w3.org/1998/Math/MathML"><mstyle mathcolor="#245BBC" mathvariant="bold">' +
    '<mi>x</mi><mo>+</mo><mn>2</mn></mstyle></math>';
  for (const [format, input, expected, length] of [
    ['latex', latex, fraction, 4],
    ['latex', tex`\mathbf{\textcolor[HTML]{245BBC}{x}}`, colored('x'), 1],
    ['mathml', mathml, row(['x', '+', '2'].map(colored)), 3],
  ]) {
    await nav('editor');
    if (await page.locator('#clear').isEnabled()) await page.locator('#clear').click();
    await page.locator('#format').selectOption(format);
    await source.fill(input);
    await nav('docx');
    await click('single');
    assert.equal(await dw('confirm').innerText(), 'Сохранить DOCX');
    if (length === 4) await snapshot('styled-fraction');
    const { bytes, name } = await download('confirm');
    assert.equal(name, 'Формула.docx');
    const saved = openDocx(bytes);
    assert.equal(saved.objects.length, 1);
    assert.deepEqual(parseFormula(saved.objects[0].omml, 'omml').tree, expected);
    assert.equal((xmlText(bytes).match(/<w:color w:val="245BBC"\/>/g) ?? []).length, length);
    assert.equal((xmlText(bytes).match(/<m:sty m:val="b"\/>/g) ?? []).length, length);
  }

  await click('demo');
  await page.locator('.dw-edit').first().click();
  await idle(page);
  await source.fill(latex);
  await click('return');
  assert.equal(await dw('dialog-title').innerText(), 'Замена формулы');
  assert.equal(await dw('dialog').locator('math').count(), 2);
  const after = dw('dialog').locator('math').last();
  assert.deepEqual(await after.locator('mi, mo').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).color)),
    Array(4).fill('rgb(36, 91, 188)'));
  await snapshot('styled-replacement');
  await click('confirm');
  const copy = openDocx((await download()).bytes);
  assert.deepEqual(parseFormula(copy.search({ number: 1 })[0].omml).tree, fraction);
  assert.deepEqual(copy.objects.slice(1).map(item => item.omml), openDocx(demoDocx()).objects.slice(1).map(item => item.omml));
  assert.equal(copy.search({ field: 'SEQ' }).length, 6);
  await done('Скачивание DOCX с жирной цветной дробью, отдельной буквой, MathML и проверенной заменой');
}

async function exportRefusal() {
  const { page, dw, nav, click, snapshot, done } = await start(360, 740, 1, true);
  const source = page.locator('#source');
  const uncertain = String.raw`\textcolor{red}{\sum_{k=1}^n k}`;
  await nav('editor');
  await source.fill(uncertain);
  await nav('docx');
  await click('single');
  assert.match(await dw('dialog-title').innerText(), /Не удалось подготовить DOCX/);
  assert.doesNotMatch(await dw('dialog-body').innerText(), /В новом файле будет/);
  await snapshot('unsupported-style');
  const original = page.getByRole('textbox', { name: 'Исходная запись' });
  await page.getByRole('button', { name: 'Выделить исходную запись' }).click();
  assert.equal(await original.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), uncertain);
  await click('confirm');
  await source.waitFor();
  assert.equal(await source.inputValue(), uncertain);
  await nav('docx');
  await click('demo');
  await page.locator('.dw-edit').first().click();
  await idle(page);
  await source.fill(uncertain);
  await click('return');
  assert.equal(await dw('dialog-title').innerText(), 'Замена остановлена');
  assert.equal(await original.inputValue(), uncertain);
  await click('cancel');
  assert.equal(await dw('undo').isEnabled(), false);
  assert.equal(await page.evaluate(() => window.fileTest.prompts.length), 0);
  await done('Отказ до выбора имени файла, исходник сохранён, небезопасная замена не применяется');
}

async function hostPicker() {
  const { page, dw, click, done } = await start(360, 780, 2, true);
  await click('demo');
  await click('all');
  await click('apply');
  for (const mode of ['cancel', 'before', 'existing', 'changed', 'extension', 'error', 'after', 'new']) {
    await page.evaluate(mode => { window.fileTest.mode = mode; }, mode);
    await click('save');
    await page.waitForFunction(() => !document.getElementById('dw-save').disabled);
    const state = await page.evaluate(() => window.fileTest);
    assert.equal(state.attemptedWorker, undefined);
    assert.equal(await page.locator('#docx').getAttribute('data-processor'), 'sync');
    assert.ok(state.prompts.at(-1).excludeAcceptAllOption);
    assert.match(state.prompts.at(-1).suggestedName, /копия\.docx$/);
    if (mode === 'cancel') assert.equal(await dw('alert').isVisible(), false);
    else if (mode !== 'new') assert.equal(await dw('alert').isVisible(), true);
    if (mode === 'new') {
      assert.equal(state.closed, 2);
      assert.equal(state.aborted, 1);
      assert.equal(openDocx(Uint8Array.from(state.bytes)).search({ symbol: 'τ' }).length, 4);
    } else if (mode === 'after') {
      assert.equal(state.closed, 1);
      assert.match(await dw('alert').innerText(), /Сохранение не подтверждено/);
      assert.doesNotMatch(await dw('alert').innerText(), /private-path/);
      await click('example');
      await dw('dialog').waitFor();
      await click('cancel');
    } else assert.equal(state.closed, 0);
    if (mode === 'before') assert.match(await dw('alert').innerText(), /Не удалось подготовить файл/);
    if (['cancel', 'before', 'existing', 'changed', 'extension'].includes(mode)) assert.equal(state.writes, 0);
  }
  await click('example');
  assert.equal(await dw('dialog').isVisible(), false, 'Подтверждённая запись не требует повторного согласия');
  assert.equal(await dw('undo').isEnabled(), false);
  await page.evaluate(() => { window.showSaveFilePicker = undefined; });
  await click('save');
  await dw('alert').waitFor();
  assert.match(await dw('alert').innerText(), /недоступно/);
  await done('Модель диалога WebView2, отмена и запрет перезаписи');
}

async function unconfirmedDownload() {
  const { page, dw, click, upload, snapshot, done } = await start(360, 760);
  await page.evaluate(() => { HTMLAnchorElement.prototype.click = () => {}; });
  await click('demo');
  await click('all');
  await click('apply');
  await click('save');
  assert.match(await page.locator('#notification').innerText(), /список загрузок/);
  const first = await dw('copy').innerText();
  assert.match(first, /изменено формул — 4$/);
  const number = await dw('copy').getAttribute('data-number');
  const sameName = await dw('name').textContent();
  await upload(demoDocx(), sameName);
  await dw('dialog').waitFor();
  assert.match(await dw('dialog-body').innerText(), /не подтвердил сохранение/);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'dw-cancel');
  await snapshot('unconfirmed-download');
  await page.keyboard.press('Escape');
  assert.equal(await dw('undo').isEnabled(), true);
  assert.equal(await page.locator('.dw-added').count(), 4);
  assert.equal(await dw('copy').innerText(), first);
  await upload(demoDocx(), sameName);
  await dw('dialog').waitFor();
  await click('confirm');
  await idle(page);
  assert.equal(await dw('name').textContent(), sameName);
  assert.notEqual(await dw('copy').getAttribute('data-number'), number);
  assert.match(await dw('copy').innerText(), /изменено формул — 0$/);
  assert.equal(await dw('dialog').isVisible(), false);
  assert.equal(await dw('undo').isEnabled(), false);
  await done('Неподтверждённое скачивание не сбрасывает правки без согласия');
}

async function sourceProtection() {
  const { page, dw, name, click, upload, download, done } = await start();
  const box = `<m:box><m:e>${run('a')}</m:e></m:box>`;
  const hidden = '<m:r><w:rPr><w:rStyle w:val="Dim"/></w:rPr><m:t>T</m:t></m:r>';
  const styles = '<w:style w:type="character" w:styleId="Dim"><w:rPr><w:vanish/></w:rPr></w:style>';
  const input = sample(
    p(formula(box + run('+y'))) + p(formula(run('T') + run('otal'))) + p(formula(hidden)),
    { related: [['styles', 'styles', styles]] },
  );
  await upload(input);
  await dw('document').waitFor();
  await idle(page);
  assert.match(await dw('rows').innerText(), /потеря структуры/i);
  await page.locator('.dw-edit').first().click();
  await idle(page);
  await page.locator('#source').fill('a+z');
  assert.equal(await dw('return').innerText(), 'К документу');
  await click('return');
  assert.equal(await dw('dialog').isVisible(), false);
  assert.equal(await dw('undo').isEnabled(), false);
  await name('find').fill('T');
  await idle(page);
  assert.equal(await page.locator('.dw-row').count(), 1);
  assert.match(await dw('rows').innerText(), /стиль/i);
  assert.equal(await dw('all').isDisabled(), true);
  await page.locator('button[data-mode=fragment]').click();
  await name('find').fill('T');
  await idle(page);
  assert.equal(await page.locator('.dw-fragment').count(), 0);
  await page.locator('button[data-mode=symbol]').click();
  await name('find').fill('y');
  await name('replace').fill('z');
  await click('all');
  await click('apply');
  assert.equal(xmlText((await download()).bytes), xmlText(input).replace('+y', '+z'));
  await done('Скрытый стиль и исходная структура защищены, точечная правка доступна');
}

async function styleCopy() {
  const { page, dw, name, click, upload, download, snapshot, done } = await start();
  const vector = '<m:r><m:rPr><m:sty m:val="bi"/></m:rPr>' +
    '<w:rPr><w:color w:val="654321"/></w:rPr><m:t>v</m:t></m:r>';
  const cell = content => '<w:tc>' + p(formula(content)) + '</w:tc>';
  const input = sample(basic + '<w:tbl><w:tr>' + cell(vector) + cell(run('x')) +
    '</w:tr><w:tr><w:trPr><w:del/></w:trPr>' + cell(run('z')) + '</w:tr></w:tbl>');
  await upload(input);
  await dw('document').waitFor();
  await idle(page);
  await dw('filters').locator('[data-mode=style]').click();
  await idle(page);
  await name('place').selectOption('table');
  await idle(page);
  const checks = page.locator('.dw-row .dw-check input');
  assert.equal(await checks.count(), 3);
  assert.equal(await checks.last().isDisabled(), true);
  assert.match(await page.locator('.dw-row').last().locator('.dw-restriction').innerText(), /\S/);
  const described = await checks.last().evaluate(input =>
    document.getElementById(input.getAttribute('aria-describedby'))?.textContent);
  assert.ok(described && described.trim());
  const color = dw('color');
  assert.equal(await color.inputValue(), '#2855a5');
  await color.fill('#123456');
  await idle(page);
  await click('remember');
  const stored = await page.evaluate(() => localStorage.getItem('formulaweave.docx.color'));
  assert.match(stored, /123456/);
  assert.match(await dw('sample').innerText(), /123456/);
  await click('all');
  assert.equal(await page.locator('.dw-check input:checked').count(), 2);
  await color.fill('#654321');
  await idle(page);
  assert.equal(await dw('apply').isDisabled(), true);
  assert.equal(await page.locator('.dw-check input:checked').count(), 0);
  assert.equal(await page.locator('.dw-check input:enabled').count(), 1);
  await click('restore');
  assert.equal(await color.inputValue(), '#123456');
  assert.equal(await page.locator('.dw-check input:enabled').count(), 2);
  await page.emulateMedia({ forcedColors:'active' });
  await checks.first().focus();
  await page.keyboard.press('Space');
  await idle(page);
  assert.equal(await dw('all').evaluate(el => el.indeterminate), true);
  assert.equal(await dw('save').isDisabled(), true);
  const preview = await page.locator('.dw-row').first().locator('.dw-math .dw-color').allInnerTexts();
  assert.match(preview.join(' '), /654321/);
  assert.match(preview.join(' '), /123456/);
  await snapshot('style-partial');
  await page.emulateMedia({ forcedColors:'none' });
  await click('apply');
  assert.match(await dw('copy').innerText(), /изменено формул — 1$/);
  const { bytes } = await download();
  const expected = unzipSync(input);
  expected[main] = strToU8(xmlText(input).replace('654321', '123456'));
  assert.deepEqual(unzipSync(bytes), expected);
  const reopened = openDocx(bytes);
  assert.match(reopened.search({ symbol: 'v' })[0].omml, /123456/);
  await click('undo');
  assert.deepEqual(unzipSync((await download()).bytes), unzipSync(input));
  await done('Образец цвета, часть формул таблицы, защищённая строка, копия и отмена');
}

async function protectedAreas() {
  const { page, dw, click, name, upload, download, done } = await start(1120, 740);
  const eq = formula(fraction(run('b'), run('T')));
  const cell = `<w:tc>${p(eq)}</w:tc>`;
  const table = `<w:tbl><w:tr><w:trPr><w:del/></w:trPr>${cell}</w:tr><w:tr>${cell}</w:tr></w:tbl>`;
  const hidden = p(`<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" style="visibility:hidden">
    <v:textbox><w:txbxContent>${p(eq)}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`);
  const input = sample(table + hidden + p(`<m:future>${eq}</m:future>`));
  await upload(input);
  await dw('document').waitFor();
  await name('find').fill('T');
  await name('replace').fill('Z');
  await name('role').selectOption('denominator');
  await idle(page);
  assert.equal(await page.locator('.dw-row').count(), 4);
  assert.equal(await page.locator('.dw-check input:disabled').count(), 3);
  await click('all');
  assert.equal(await dw('apply').innerText(), 'Применить 1 замену');
  await click('apply');
  const saved = openDocx((await download()).bytes);
  assert.deepEqual(saved.search({ symbol: 'Z' }).map(hit => [hit.table, hit.row]), [[1, 2]]);
  assert.equal(saved.search({ symbol: 'T' }).filter(hit => hit.readOnly).length, 3);
  await click('undo');
  assert.equal(xmlText((await download()).bytes), xmlText(input));
  await done('Исправления строк, скрытые надписи и неизвестные контейнеры не попадают в групповую замену');
}

async function notificationReflow() {
  const { page, click, snapshot, done } = await start(1140, 760);
  await click('demo');
  await click('all');
  await click('apply');
  await page.waitForFunction(() => document.activeElement.id === 'dw-save');
  await click('undo');
  const notice = page.locator('#notification');
  await notice.waitFor();
  const before = await notice.boundingBox();
  await page.evaluate(() => {
    const extra = document.createElement('span');
    extra.id = 'additional-navigation';
    extra.style.width = '48px';
    document.getElementById('navigation').append(extra);
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await checkNotice(page, 'navigation');
  await page.locator('#additional-navigation').evaluate(el => el.remove());
  await checkWidth(page, 360, 1, 'Уведомление');
  const rect = await notice.boundingBox();
  assert.notEqual(rect.x, before.x);
  assert.ok(rect && rect.width >= 180 && rect.height < 95 && rect.x >= 0 && rect.x + rect.width <= 360);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'dw-redo');
  await snapshot('notification-narrow', false);
  await done('Уведомление после расширения навигации и перехода с 1140 на 360 пикселей');
}

async function checkNotice(page, state) {
  const result = await page.evaluate(() => {
    const notice = document.getElementById('notification');
    const rect = notice.getBoundingClientRect();
    const nav = document.getElementById('navigation');
    const controls = document.querySelectorAll('button, input, select, textarea, math-field, summary, a[href], :focus');
    const collisions = [...controls].filter(el => {
      if (el === document.body || notice.parentElement.contains(el) || !el.checkVisibility()) return false;
      const box = el.getBoundingClientRect();
      return Math.min(rect.right, box.right) > Math.max(rect.left, box.left) &&
        Math.min(rect.bottom, box.bottom) > Math.max(rect.top, box.top);
    }).map(el => el.id || el.textContent.slice(0, 40));
    return {
      width: innerWidth, panels: nav.children.length, collisions,
      overflow: Math.max(document.documentElement.scrollWidth - innerWidth, nav.scrollWidth - nav.clientWidth),
      visible: notice.checkVisibility() && rect.width > 100 && rect.height >= 40 &&
        rect.x >= 0 && rect.y >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
      role: notice.getAttribute('role'),
    };
  });
  report.notifications.push({ state, ...result });
  assert.equal(result.role, 'status');
  assert.ok(result.visible && result.overflow <= 1, JSON.stringify(result));
  assert.deepEqual(result.collisions, [], JSON.stringify(result));
}

async function notificationLayout() {
  const { page, dw, nav, click, upload, snapshot, done } = await start(1140, 810);
  await page.evaluate(() => { HTMLAnchorElement.prototype.click = () => {}; });
  await click('demo');
  const close = page.getByRole('button', { name: 'Скрыть уведомление', exact: true });
  const frame = page.locator('#notice-frame');
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const layout = () => page.evaluate(() => ['navigation', 'dw-save', 'dw-filters', 'dw-rows'].map(id =>
    document.getElementById(id).getBoundingClientRect().toJSON()));
  for (const n of [2, 3, 4]) {
    await page.evaluate(n => {
      const bar = document.getElementById('navigation');
      if (bar.children.length >= n) return;
      const button = document.createElement('button');
      button.textContent = n === 3 ? 'Библиотека' : 'В Word';
      bar.append(button);
    }, n);
    await settle();
    const initial = await layout();
    await click('save');
    await settle();
    assert.deepEqual(await layout(), initial, 'Сообщение сдвинуло элементы документа');
    for (const width of [320, 360, 400, 480, 520, 560, 610, 645, 688, 730, 756, 768, 840,
      935, 950, 960, 980, 1024, 1064, 1120, 1192, 1279, 1350, 1366, 1440, 1600]) {
      await page.setViewportSize({ width, height: 810 });
      await settle();
      await checkNotice(page, 'download');
      if (n === 4 && [360, 1600].includes(width)) await snapshot('notice-' + width, width === 360);
    }
    const after = await layout();
    await close.focus();
    await page.keyboard.press('Escape');
    assert.ok(await frame.isHidden());
    assert.deepEqual(await layout(), after);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'dw-save');
    await page.locator('#notice-dismiss').evaluate(el => el.focus());
    assert.equal(await page.evaluate(() => document.activeElement.id), 'dw-save');
  }
  await page.setViewportSize({ width: 360, height: 700 });
  await click('save');
  await nav('editor');
  await page.locator('#source').focus();
  await settle();
  await checkNotice(page, 'editor');
  await nav('docx');
  await close.click();
  assert.ok(await frame.isHidden());
  await upload(sample(p(formula(run('x+'.repeat(499) + 'x')))));
  await page.waitForFunction(() => document.getElementById('dw-name').textContent === 'Проверка.docx');
  await page.locator('#dw-filters input[name=find]').fill('x');
  await idle(page);
  const positions = page.locator('.dw-detail input');
  assert.equal(await positions.count(), 500);
  await click('save');
  for (const i of [1, 25, 115, 250, 400, 498]) {
    await positions.nth(i).focus();
    await positions.nth(i).evaluate(el => el.scrollIntoView({ block: 'center' }));
    await settle();
    await checkNotice(page, 'scroll');
    assert.ok(await positions.nth(i).evaluate(el => el === document.activeElement));
  }
  await close.click();
  assert.ok(await frame.isHidden());
  await done('Положение уведомления, 2–4 раздела, смена панели, фокус и прокрутка 500 вхождений');
}

async function checkWidth(page, width, dpr, state) {
  const height = width < 761 ? 700 : 800;
  await page.setViewportSize({ width, height });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const stats = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
    overflow: [...document.querySelectorAll('#docx button,#docx input,#docx select,#docx .dw-math')].filter(el => {
      const rect = el.getBoundingClientRect();
      return rect.width && (rect.left < -1 || rect.right > document.documentElement.clientWidth + 1);
    }).map(el => el.id || el.className),
  }));
  assert.equal(stats.width, stats.viewport, `${state} · Горизонтальная прокрутка при ширине ${width}`);
  assert.deepEqual(stats.overflow, [], `${state} · Положение элементов при ширине ${width}`);
  report.widths.push({ width, height, dpr, state });
}

async function activeDraft() {
  const { page, nav, dw, click, snapshot, done } = await start(360, 700);
  const widths = [320, 360, 390, 391, 394, 420, 480, 539, 540, 541, 560, 600, 601, 760, 761];
  await nav('editor');
  const source = page.locator('#source');
  await source.fill('x+1');
  await source.selectText();
  await nav('docx');
  await click('demo');
  const single = page.getByRole('button', { name: 'Формула из редактора', exact: true });
  assert.equal(await single.isVisible(), true);
  await single.focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'dw-open');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'dw-save');
  await dw('all').focus();
  await page.keyboard.press('Space');
  await idle(page);
  assert.equal(await dw('apply').isEnabled(), true);
  for (const width of widths) {
    await checkWidth(page, width, 1, 'Непустой черновик');
    if (width === 360) await snapshot('draft-360');
  }
  await checkWidth(page, 360, 1, 'Смена режима');
  await page.getByRole('button', { name: 'Текст', exact: true }).click();
  const query = page.getByRole('textbox', { name: 'Часть текста', exact: true });
  await query.fill('T');
  await idle(page);
  await query.selectText();
  assert.equal(await query.evaluate(input => input.value.slice(input.selectionStart, input.selectionEnd)), 'T');
  assert.equal(await page.getByRole('combobox', { name: 'Позиция в формуле' }).inputValue(), 'denominator');
  assert.equal(await dw('apply').isVisible(), false);
  assert.equal(await dw('all').isVisible(), false);
  assert.equal(await dw('save').isEnabled(), true);
  for (const width of widths) {
    await checkWidth(page, width, 1, 'Поиск по тексту');
    if (width === 560) await snapshot('draft-text-560');
  }
  await checkWidth(page, 320, 1, 'Перед правкой');
  await page.getByRole('button', { name: 'Открыть в редакторе. Формула (1)', exact: true }).click();
  await source.fill('a+b');
  await click('return');
  await dw('dialog').waitFor();
  await checkWidth(page, 320, 1, 'Подтверждение');
  await click('confirm');
  await page.waitForFunction(() => document.activeElement.id === 'dw-save');
  assert.equal(await single.isVisible(), true);
  assert.equal(await dw('undo').isEnabled(), true);
  for (const width of widths) {
    await checkWidth(page, width, 1, 'Возврат из редактора');
    if (width === 320) await snapshot('draft-return-320');
  }
  await done('Непустой черновик, поиск по тексту и возврат из редактора на узком экране');
}

async function responsive(dpr) {
  const { page, dw, click, snapshot, done } = await start(320, 640, dpr);
  await click('demo');
  await click('all');
  for (const width of dpr === 2 ? [320, 420, 640] : [320, 360, 390, 540, 541, 680, 760, 761, 880, 960, 1024, 1280, 1440]) {
    await checkWidth(page, width, dpr, 'Образец');
    if ([320, 640, 760, 960, 1440].includes(width)) await snapshot(`size-${width}-${dpr}`);
  }
  if (dpr === 2) {
    await click('fold');
    assert.equal(await dw('fold').getAttribute('aria-expanded'), 'false');
    await click('apply');
    await snapshot('compact-after');
  }
  await done('Ширины экрана при DPR ' + dpr);
}

try {
  if (evidence) await mkdir(evidence);
  assert.deepEqual(await readFile(resolve(dist, 'licenses/fflate.txt')), await readFile(resolve('node_modules/fflate/LICENSE')));
  await unitsAndFormatting();
  await writerBrowser(start);
  await styledDownloads();
  await exportRefusal();
  await notificationReflow();
  await notificationLayout();
  await sourceProtection();
  await protectedAreas();
  await styleCopy();
  await unconfirmedDownload();
  await activeDraft();
  await batch();
  await individual();
  await structure();
  await allNumberLocations();
  await numberReport();
  await notation();
  await selection();
  await switchFile();
  await failures();
  await checkCopy(start, idle);
  await filters();
  await longFormula();
  await single();
  await hostPicker();
  await responsive(1);
  await responsive(2);
  assert.ok(requested.includes('app.js'));
  assert.deepEqual(errors, []);
  console.log(`axe — ${report.accessibility.length} проверок. Внешних запросов нет.`);
} finally {
  await browser.close();
  if (evidence) await writeFile(resolve(evidence, 'report.json'), JSON.stringify({ ...report, errors }, null, 2));
}
