import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { palette, painted } from '../library/contrast.mjs';
import { encodeLibrary } from '../../src/library/catalog.js';

const sections = ['editorPanel', 'docx', 'library', 'word-tools'];
const labels = ['Редактор', 'Документ', 'Библиотека', 'В Word'];

async function scenario(open, output, report, width, scale) {
  const height = Math.round(780 / scale);
  const { ctx, p, requests, ready, prepared, key, get } = await open(width, height, { scale });
  const find = selector => p.locator(selector);
  const button = id => find('#navigation [aria-controls="' + id + '"]');
  const focus = async selector => assert.ok(await find(selector).first().evaluate(n => n === document.activeElement),
    'Фокус ' + selector + ' при ширине ' + width);
  const press = async selector => {
    await find(selector).first().focus();
    await key('Enter');
  };
  const nav = async id => {
    await button(id).focus();
    await key('Enter');
    await find('#' + id).waitFor();
    assert.equal(await button(id).getAttribute('aria-current'), 'page');
    if (id === 'word-tools') await ready();
  };
  const proof = report['combined-' + width] = { scale, states: {} };
  const source = () => find('#source').inputValue();
  const settle = () => p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  async function inspect(name, axe = false) {
    await settle();
    const result = await p.evaluate(() => {
      const current = document.querySelector('#workspace > :not([hidden])');
      const elements = [...document.querySelectorAll('#navigation button,dialog[open] button,dialog[open] input'),
        ...current.querySelectorAll('button,input,textarea,select,summary')].filter(el => el.offsetWidth);
      const nav = [...document.querySelectorAll('#navigation button')];
      const rect = node => node.getBoundingClientRect();
      return {
        fullWidth: document.documentElement.scrollWidth,
        clipped: elements.filter(el => rect(el).left < -.5 || rect(el).right > innerWidth + .5 ||
          el.matches('button') && el.scrollWidth > el.clientWidth + 1).map(el => el.id || el.className || el.textContent),
        lines: new Set(nav.map(el => Math.round(rect(el).top))).size,
        order: nav.map(el => el.getAttribute('aria-controls')),
        tab: current.id,
        dialog: document.querySelector('dialog[open]')?.getAttribute('aria-labelledby'),
        focus: document.activeElement.id || document.activeElement.className,
      };
    });
    proof.states[name] = result;
    if (output) await p.screenshot({path: resolve(output, 'combined-' + width + '-' + name + '.png'),
      fullPage: !result.dialog, animations: 'disabled', caret: 'hide'});
    assert.equal(result.fullWidth, width, name + ' ' + width);
    assert.deepEqual(result.clipped, [], name + ' ' + width);
    assert.deepEqual(result.order, sections);
    assert.equal(result.lines, width < 310 ? 2 : 1, 'Строк навигации ' + width);
    if (!axe) return;
    const issues = await p.evaluate(async () => {
      const audit = await window.axe.run(document, { preload: false, runOnly: { type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
      return audit.violations.map(v => [v.id, v.nodes.map(n => [n.target, n.failureSummary])]);
    });
    result.violations = issues;
    assert.deepEqual(issues, [], 'axe ' + width + ' ' + name);
  }

  try {
    assert.equal(await p.evaluate(() => window.testEditor), undefined);
    await find('.fw-info p').filter({ hasText: /профил|недоступно/ }).waitFor({ state: 'attached' });
    assert.deepEqual(await find('#navigation button').allTextContents(), labels);
    await button('editorPanel').focus();
    for (const id of sections) {
      if (id !== 'editorPanel') await key('Tab');
      await focus('[aria-controls="' + id + '"]');
    }
    await key('Enter');
    await ready();
    assert.equal((await requests('tools.scan')).length, 1);
    await nav('editorPanel');
    await find('#format').selectOption('latex');
    await key('Alt+2');
    await focus('#source');
    await p.keyboard.insertText('x');
    await press('.fw-style-toggle');
    await key('Tab');
    await focus('[data-variant=normal]');
    await key('ArrowRight');
    await key('Space');
    await key('Tab');
    await key('ArrowRight');
    await key('Space');
    await focus('[data-color="#245BBC"]');
    const styled = await source();
    assert.match(styled, /245BBC.*mathbf/);
    await inspect('editor', true);
    await press('#word-insert');
    await p.waitForFunction(() => document.querySelector('#word-target').textContent.includes('Заменить 1 формулу'));
    const initial = await requests('insert');
    assert.equal(initial.length, 1);
    assert.match(initial[0].omml, /m:val="b".*w:val="245BBC"/);
    await press('.fw-save');
    await focus('.fw-name input');
    await inspect('save', true);
    await key('Escape');
    await find('.fw-dialog').waitFor({ state: 'hidden' });
    await focus('.fw-save');
    await key('Enter');
    await focus('.fw-name input');
    await p.keyboard.insertText('Исходная буква');
    await key('Enter');
    await find('.fw-dialog').waitFor({ state: 'hidden' });
    await nav('library');
    await find('.fw-insert').first().waitFor();
    await inspect('library', true);
    await p.evaluate(() => {
      window.showSaveFilePicker = async () => {
        let saved = '';
        return { name: 'test.json', getFile: async () => new Blob([saved]),
          createWritable: async () => ({ write: async value => { saved = value; }, close: async () => { window.saved = saved; } }) };
      };
    });
    await press('.fw-transfer button:nth-child(2)');
    await p.waitForFunction(() => window.saved);
    const backup = await p.evaluate(() => window.saved);
    assert.doesNotMatch(backup, /editor\.|word\.|docx-|context|token|revision|\.docx/);
    assert.deepEqual(JSON.parse(backup).items, [
      { name: 'Исходная буква', source: 'x', format: 'latex', variant: 'bold', color: '#245BBC' },
    ]);
    await press('.fw-insert');
    await find('.fw-dialog[open]').waitFor();
    await inspect('copy', true);
    await press('.fw-dialog .primary');
    await find('#editorPanel').waitFor();
    assert.equal(await source(), styled);
    await press('#word-insert');
    assert.equal(await find('#word-insert').innerText(), 'Подтвердить замену');
    await nav('library');
    await nav('editorPanel');
    assert.equal(await find('#word-insert').innerText(), 'Применить в Word');
    await press('#word-insert');
    assert.equal(await find('#word-insert').innerText(), 'Подтвердить замену');
    assert.equal((await requests('insert')).length, 1);

    await nav('docx');
    await press('#dw-demo');
    await find('#dw-document').waitFor();
    await inspect('docx', true);
    await find('#dw-all').focus(); await key('Space');
    await find('#dw-apply:enabled').waitFor();
    await inspect('docx-comparison', true);
    await find('#dw-all').focus(); await key('Space');
    await press('.dw-row .dw-edit');
    await find('#dw-return').waitFor();
    const linked = await source();
    assert.notEqual(linked, styled);
    await nav('library');
    await press('.fw-insert');
    await press('.fw-dialog .primary');
    await find('#editorPanel').waitFor();
    assert.equal(await source(), styled);
    assert.ok(await find('#dw-return').isHidden());
    await key('Alt+1'); await key('Control+z');
    assert.equal(await source(), linked);
    assert.ok(await find('#dw-return').isVisible());
    await nav('word-tools');
    await get('symbol').focus();
    await key('Shift+KeyT');
    assert.equal(await get('symbol').inputValue(), 'T');
    await key('Tab');
    await focus('#wt-replace');
    await p.keyboard.insertText('τ');
    await key('Tab');
    await focus('#wt-sectionId');
    await key('Home'); await key('ArrowDown');
    assert.equal(await get('sectionId').inputValue(), 's1');
    await key('Tab'); await focus('#wt-role');
    await key('Home'); await key('ArrowDown'); await key('ArrowDown');
    assert.equal(await get('role').inputValue(), 'denominator');
    await key('Tab'); await focus('#wt-place');
    await key('End');
    assert.equal(await find('#wt-rows .wt-row').count(), 1);
    await key('Home');
    assert.equal(await find('#wt-rows .wt-row').count(), 4);
    await key('Tab'); await focus('#wt-extra summary');
    await key('Tab'); await focus('#wt-all');
    await key('Space'); await prepared();
    await inspect('word', true);
    const preview = find('.wt-row[data-id=m1] math').first();
    assert.equal(await preview.locator('mfrac').count(), 1);
    const order = [];
    for (let i = 0; i < 12; ++i) {
      await key('Tab');
      const current = await p.evaluate(() => {
        const node = document.activeElement;
        return node.dataset.choice || node.id || node.className;
      });
      order.push(current);
      if (current === 'wt-apply') break;
    }
    assert.deepEqual(order, ['m1', 'wt-jump', 'm2', 'wt-jump', 'm3', 'wt-jump', 'm4', 'wt-jump', 'wt-apply']);
    proof.tabOrder = order;
    await key('Enter');
    await get('next').waitFor();
    await focus('#wt-next');
    await inspect('applied', true);
    assert.equal((await requests('tools.apply')).length, 1);
    await nav('editorPanel');
    assert.equal(await source(), linked);
    assert.ok(await find('#dw-return').isVisible());
    assert.ok(await find('#word-insert').isDisabled());
    await press('#dw-return');
    assert.ok(await find('#dw-document').isVisible());
    assert.ok(await find('#dw-undo').isDisabled());
    await nav('editorPanel');
    await press('#word-selection');
    await find('#word-insert:enabled').waitFor();
    assert.equal((await requests('selection')).at(-1).refresh, true);
    assert.equal((await requests('insert')).length, 1);
    assert.match(await source(), /245BBC/);
    await p.evaluate(() => window.chrome.webview.deactivate());
    await p.waitForFunction(() => document.getElementById('word-insert').disabled);
    assert.match(await source(), /245BBC/);
    console.log('Четыре панели, клавиатура, оформление, привязки и подтверждение Word OK', width, scale);
  } finally { await ctx.close(); }
}

async function highContrast(open, output, report, scheme, width) {
  const { ctx, p, get, nav, ready, selectGroup } = await open(width, 720, { colors: 'active' });
  try {
    await p.emulateMedia({ colorScheme: scheme, forcedColors: 'active' });
    await nav.focus(); await p.keyboard.press('Enter'); await ready();
    await selectGroup();
    const colors = await palette(p);
    const css = (selector, property, pseudo) => p.locator(selector).first().evaluate(
      (el, [property, pseudo]) => getComputedStyle(el, pseudo)[property], [property, pseudo]);
    assert.equal(await css('#navigation [aria-current=page]', 'textDecorationLine'), 'underline');
    assert.equal(await css('#wt-search-tab', 'borderBottomColor', '::after'), colors.Highlight);
    assert.equal(await css('#wt-rows .dw-added', 'color'), colors.CanvasText);
    assert.equal(await css('#wt-rows .dw-removed', 'color'), colors.CanvasText);
    assert.equal(await css('#wt-rows .dw-arrow .icon', 'color'), colors.CanvasText);
    assert.equal(await css('#wt-rows .wt-jump .icon', 'color'), colors.ButtonText);
    assert.equal(await css('#wt-rows .dw-removed', 'textDecorationStyle'), 'dotted');
    await get('search-tab').focus(); await p.keyboard.press('Tab');
    const focused = await p.evaluate(() => document.activeElement.id);
    assert.ok(['wt-fold', 'wt-reset'].includes(focused));
    assert.equal(await css('#' + focused, 'outlineColor'), colors.Highlight);
    const ui = { page: p, find: selector => p.locator(selector) };
    const name = 'word-forced-' + scheme + '-' + width;
    await painted(ui, name + '-symbol', '#wt-rows .dw-added', colors.CanvasText);
    await painted(ui, name + '-arrow', '#wt-rows .dw-arrow .icon', colors.CanvasText);
    await get('search-tab').focus(); await p.keyboard.press('ArrowRight');
    await get('numbers-tab').focus(); await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'wt-number');
    assert.equal(await css('#wt-number', 'outlineColor'), colors.Highlight);
    await painted(ui, name + '-number', '#wt-number', colors.ButtonText);
    report[name] = { active: 'wt-number', colors };
    console.log('Принудительные цвета в Word и фактически отрисованные символы OK', scheme, width);
  } finally { await ctx.close(); }
}

async function verifyDelayedTransfers(open, report) {
  const { ctx, p, nav, ready, get, requests, selectGroup, key } = await open(760, 600);
  try {
    const library = p.locator('#navigation [aria-controls=library]');
    const picker = p.locator('.fw-transfer button').first();
    const modal = p.locator('.fw-dialog');
    const source = p.locator('#source');
    const saved = await encodeLibrary([{ name: 'Проба', source: 'a+1', format: 'latex', variant: null, color: null }]);
    await source.fill('q+1');
    await library.click();
    await p.locator('.fw-transfer button:first-child:enabled').waitFor();
    await p.evaluate(saved => {
      const delayed = Promise.withResolvers();
      window.releaseBackup = delayed.resolve;
      window.backupReads = 0;
      window.showOpenFilePicker = async () => {
        await delayed.promise;
        return [{ name: 'example.json', getFile: async () => {
          window.backupReads++;
          return new File([saved], 'example.json', { type: 'application/json' });
        } }];
      };
    }, saved);
    await picker.focus(); await key('Enter');
    assert.ok(await picker.isDisabled());
    await nav.click(); await ready(); await selectGroup();
    await get('apply').focus();
    await p.evaluate(async () => {
      window.releaseBackup();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.equal(await p.evaluate(() => window.backupReads), 0);
    assert.ok(await modal.isHidden());
    assert.ok(await get('apply').evaluate(button => document.activeElement === button && !button.disabled));
    assert.equal((await requests('tools.apply')).length, 0);

    // Conversely, a delayed Word read must not cover an import dialog or
    // restore its previous one-use write authorization in the background.
    await p.evaluate(() => { window.chrome.webview.hold = 'tools.scan'; });
    await get('refresh').click();
    await p.waitForFunction(() => window.chrome.webview.held.length === 1);
    await library.click();
    await picker.focus(); await key('Enter');
    await p.locator('.fw-dialog[open] .fw-import strong').waitFor();
    const confirm = p.locator('.fw-dialog-actions .primary');
    await confirm.focus();
    await p.evaluate(async () => {
      window.chrome.webview.release();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.ok(await modal.isVisible());
    assert.ok(await confirm.evaluate(button => document.activeElement === button));
    assert.equal(await get('name').textContent(), '');
    assert.equal(await p.locator('#word-tools math').count(), 0);
    assert.equal(await p.evaluate(() => window.backupReads), 1);
    await key('Escape');
    await modal.waitFor({ state: 'hidden' });
    await nav.click(); await ready();
    assert.ok(await get('apply').isDisabled());
    assert.equal((await requests('tools.apply')).length, 0);
    assert.equal(await source.inputValue(), 'q+1');
    report.delayedTransfers = { staleFileReads: 0, explicitFileReads: 1, writes: 0, focusPreserved: true };
    console.log('Поздний выбор JSON и ответ Word не подменяют активную вкладку, фокус или черновик.');
  } finally { await ctx.close(); }
}

export async function checkPanels(open, output, report) {
  await verifyDelayedTransfers(open, report);
  for (const [width, scale] of [[320, 1], [180, 2]]) await scenario(open, output, report, width, scale);
  for (const [scheme, width] of [['dark', 320], ['light', 760]]) await highContrast(open, output, report, scheme, width);
}
