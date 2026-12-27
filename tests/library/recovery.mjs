import assert from 'node:assert/strict';
import {parseFormula, serializeFormula} from '../../src/core/index.js';
import {fraction, root, symbol} from '../../src/core/tree.js';

const red = '\\textcolor[HTML]{BB3333}{\\mathbf{x}}';
const wordSource = serializeFormula(parseFormula(red, 'latex').tree, 'omml').text;
const mathmlSource = '<math><mi mathvariant="bold" mathcolor="#BB3333">x</mi></math>';

export async function saveCurrent(ui) {
  const {page, find, press} = ui;
  const command = page.getByRole('button', {name:'Сохранить текущую', exact:true});
  const name = find('.fw-name input');
  const dialog = find('.fw-dialog');
  async function open(method, source) {
    assert.ok(await command.isEnabled());
    if (method === 'click') await command.click();
    else {
      await command.focus();
      await press(method);
    }
    await name.waitFor();
    assert.ok(await name.evaluate(el => el === document.activeElement));
    assert.equal(await dialog.locator('textarea').inputValue(), source);
  }
  async function closed(expected) {
    await dialog.waitFor({state:'hidden'});
    assert.ok(await command.evaluate(el => el === document.activeElement));
    assert.deepEqual(await ui.names(), expected);
  }

  await ui.library();
  assert.ok(await command.isDisabled());
  const expected = [];
  for (const [source, method] of [['x+7','click'], ['z+8','Enter'], ['t+9','Space']]) {
    await ui.edit();
    await ui.set(source);
    await ui.library();
    for (const cancel of ['click','Enter','Space']) {
      await open(cancel, source);
      await name.fill('Отмена');
      if (cancel === 'click') await dialog.getByRole('button',{name:'Отмена', exact:true}).click();
      else await press('Escape');
      await closed(expected);
    }
    await open(method, source);
    await name.fill('Формула ' + source);
    if (method === 'click') await ui.confirm();
    else await press('Enter');
    expected.unshift('Формула ' + source);
    await closed(expected);
    await ui.insert();
    assert.equal(await ui.source(), source);
    await ui.library();
  }
  if (await page.evaluate(() => !!window.testEditor)) {
    await open('Enter', 't+9');
    await name.fill('Устаревшая');
    await page.evaluate(() => window.testEditor.setDraft('k+2','latex',{context:'doc.2'}));
    await press('Enter');
    await dialog.locator('.fw-error').filter({hasText:'изменилась'}).waitFor();
    await press('Escape');
    await closed(expected);
    await ui.edit();
    assert.equal(await ui.source(), 'k+2');
  }
  console.log('Сохранить текущую, три способа запуска, отмена и фокус OK');
}

export async function mixedSources(ui) {
  const {page, find, click, press} = ui;
  const host = await page.evaluate(() => !!window.chrome?.webview);
  for (const [format, source] of [['omml',wordSource], ['mathml',mathmlSource]]) {
    if (host) {
      // Feed the real Word client one equation in response to its initial read.
      if (format !== 'omml') break;
      await page.evaluate(omml => {
        const channel = window.chrome.webview;
        const [request] = channel.calls;
        channel.dispatchEvent(new MessageEvent('message', {
          data:{version:1,action:'selection',windowId:'w1',documentId:'d1',
            ok:true,id:request.id,token:'selection-1',kind:'equation',omml},
        }));
      }, source);
      await find('#word-insert:enabled').waitFor();
    } else {
      if (await find('#clear').isEnabled()) await click('#clear');
      await find('#format').selectOption(format);
      await ui.set(source);
    }
    await ui.save(format + ' до');
    await ui.library();
    await ui.insert();
    if (host) await ui.confirm();
    assert.equal(await ui.source(), red);
    await press('Alt+1','End','Shift+ArrowLeft','5');
    const changed = red.replace('{x}', '{5}');
    assert.equal(await ui.source(), changed);
    await ui.save(format + ' после');
    await ui.library();
    const rows = await ui.names();
    assert.deepEqual(rows.slice(0,2), [format + ' после',format + ' до']);
    if (!host) {
      const items = JSON.parse(await ui.download()).items;
      assert.deepEqual(items.slice(0,2).map(item => [item.format,item.source]), [
        ['latex',changed], [format,source],
      ]);
    }
    await ui.insert();
    assert.equal(await ui.source(), changed);
    await find('#format').selectOption('omml');
    assert.equal(await ui.source(), wordSource.replace('>x<','>5<'));
    await ui.library();
    await find('.fw-insert').nth(1).click();
    assert.equal(await ui.source(), red);
    if (host) {
      assert.equal(await page.evaluate(() => window.testEditor.getDraft().context), null);
      assert.deepEqual(await page.evaluate(() => window.chrome.webview.calls.map(x => x.action)), ['selection']);
    }
  }
  console.log('Повторное сохранение цветного полужирного символа после правки OK');
}

export function wordSelection() {
  const channel = new EventTarget();
  channel.calls = [];
  channel.postMessage = request => channel.calls.push(structuredClone(request));
  window.chrome ??= {};
  Object.defineProperty(window.chrome, 'webview', {value:channel});
}

export async function recoveryChecks(ui) {
  const {page, find, click} = ui;
  await page.evaluate(() => {
    window.prompts = 0;
    window.showSaveFilePicker = () => {window.prompts++; throw new Error('Запись запрещена');};
  });
  const doc = () => click('#navigation [aria-controls="docx"]');
  const snapshot = () => page.evaluate(() => window.testEditor.getDraft());
  async function selected() {
    await click('#dw-dialog .dw-fragment');
    return find('#dw-dialog .dw-original').evaluate(el => el.value.slice(el.selectionStart,el.selectionEnd));
  }
  const green = '[data-color="#087558"]';
  const baseOnly = serializeFormula(root(fraction(symbol('a'),symbol('b'),'lin')), 'omml').text;
  await click('.fw-style-toggle');
  for (const [source,format,kind] of [
    ['\\sqrt{x}','latex','latex'], ['\\sum_{k=1}^{n}k','latex','latex'],
    ['\\left(x+1\\right)','latex','latex'],
    ['<math><msqrt><mi>AB</mi></msqrt></math>', 'mathml','mathml'],
    [baseOnly, 'omml','base'],
    ['  \\textcolor{red}{\\sqrt{x}}  ','latex','direct'],
  ]) {
    await page.evaluate(([s,f]) => window.testEditor.setDraft(s,f), [source, format]);
    if (kind !== 'direct') await click(green);
    const shown = await ui.source();
    const before = await snapshot();
    await doc();
    await click('#dw-single');
    assert.equal(await find('#dw-dialog-title').innerText(),'Не удалось подготовить DOCX');
    const text = await selected();
    if (kind === 'base') {
      assert.match(await find('#dw-dialog-body').innerText(), /до оформления/);
      assert.equal(text, source);
    } else {
      if (kind === 'direct') assert.equal(text, source);
      if (kind === 'latex') assert.equal(text, shown);
      assert.deepEqual(parseFormula(text,kind === 'mathml' ? 'mathml' : 'latex').tree, before.tree);
    }
    if (source === '\\sqrt{x}') await ui.audit('docx-source-after-formatting');
    await click('#dw-confirm');
    await find('#editorPanel').waitFor();
    assert.deepEqual(await snapshot(), before);
  }
  await doc();
  await click('#dw-demo');
  await find('.dw-edit').first().click();
  await ui.set('\\sqrt{x}');
  await click(green);
  const original = await snapshot();
  await click('#dw-return');
  assert.equal(await find('#dw-dialog-title').innerText(), 'Замена остановлена');
  assert.deepEqual(parseFormula(await selected(),'latex').tree, original.tree);
  await click('#dw-cancel');
  assert.ok(await find('#dw-undo').isDisabled());
  assert.equal(await page.evaluate(() => window.prompts), 0);
  assert.deepEqual(await page.evaluate(() => navigator.clipboard.writes), []);
  console.log('Отказ DOCX сохраняет точную исходную или проверенную оформленную запись OK');
}
