import assert from 'node:assert/strict';
import {freshProfile, run} from './driver.mjs';
import {installHost} from './word.mjs';
import {sample, basic} from '../docx/fixtures.js';
import {openDocx} from '../../src/docx/index.js';
import {parseFormula} from '../../src/core/index.js';

async function destinations(ui) {
  const {page, find, click} = ui;
  const source = '\\frac{\\sqrt{x+1}}{y-2}';
  const expected = parseFormula(source, 'latex').tree;
  const original = Buffer.from(sample(basic + basic));
  const before = openDocx(original);
  const action = name => page.getByRole('button', {name, exact:true});
  const calls = () => page.evaluate(() => window.chrome.webview.calls);
  const files = () => page.evaluate(() => Object.keys(window.outputs));

  // The host and file handles are synthetic. The editor, DOCX processor,
  // library and all four commands run through the application UI.
  await page.evaluate(() => {
    window.outputs = Object.create(null);
    document.querySelector('#dw-file').addEventListener('change', event => {
      window.originalFile = event.target.files[0];
    }, {capture:true, once:true});
    window.showSaveFilePicker = async ({suggestedName:name}) => {
      let file = new File([], name, {lastModified:1});
      let pending;
      return {
        name,
        getFile: async () => file,
        createWritable: async () => ({
          async write(bytes) { pending = new Uint8Array(bytes); },
          async close() {
            file = new File([pending], name);
            window.outputs[name] = Array.from(pending);
          },
          async abort() { pending = null; },
        }),
      };
    };
  });

  await click('[aria-controls="docx"]');
  await find('#dw-file').setInputFiles({
    name:'Проверка.docx', mimeType:'application/octet-stream', buffer:original,
  });
  await find('.dw-edit').first().click();
  await find('#dw-return').waitFor();
  await find('#format').selectOption('latex');
  await ui.set(source);

  await action('В библиотеку').click();
  await find('.fw-name input').fill('Дробь с корнем');
  await ui.confirm();
  await ui.library();
  assert.deepEqual(await ui.names(), ['Дробь с корнем']);
  assert.deepEqual(await files(), []);
  await ui.edit();

  await click('.ff-trigger');
  await find('.ff-picker select').selectOption('latex');
  await action('Сохранить файл').click();
  await ui.message(/сохранён и проверен/);
  const tex = 'FormulaWeave-LaTeX.tex';
  assert.deepEqual(await files(), [tex]);
  const read = async name => Buffer.from(
    await page.evaluate(key => window.outputs[key], name));
  assert.deepEqual(parseFormula((await read(tex)).toString(), 'latex').tree, expected);

  await click('#dw-return');
  await click('#dw-confirm');
  await find('#dw-dialog').waitFor({state:'hidden'});
  assert.match(await find('#dw-copy').innerText(), /изменено формул — 1/);
  await action('Сохранить копию DOCX').click();
  await ui.message(/Копия сохранена/);
  const name = 'Проверка — копия.docx';
  assert.deepEqual(await files(), [tex, name]);
  const copy = openDocx(await read(name));
  assert.equal(copy.objects.length, 2);
  assert.deepEqual(parseFormula(copy.objects[0].omml, 'omml').tree, expected);
  assert.equal(copy.objects[1].omml, before.objects[1].omml);
  assert.deepEqual(Buffer.from(await page.evaluate(async () =>
    Array.from(new Uint8Array(await window.originalFile.arrayBuffer())))), original);
  assert.deepEqual((await calls()).map(c => c.action), ['selection']);

  await ui.edit();
  await action('Применить в Word').click();
  await ui.message(/Уравнение вставлено/);
  const sent = await calls();
  assert.deepEqual(sent.map(c => c.action), ['selection', 'insert']);
  assert.equal(sent[1].windowId, 'w1');
  assert.equal(sent[1].documentId, 'd1');
  assert.deepEqual(parseFormula(sent[1].omml, 'omml').tree, expected);
  assert.deepEqual(await files(), [tex, name]);

  await ui.library();
  assert.deepEqual(await ui.names(), ['Дробь с корнем']);
  await ui.insert();
  await ui.confirm();
  assert.deepEqual(await page.evaluate(() => testEditor.getDraft().tree), expected);
  assert.equal(await page.evaluate(() => testEditor.getDraft().context), null);
  assert.equal((await calls()).length, 2);
  console.log('Одна дробь, четыре действия и неизменный исходный DOCX OK');
}

await freshProfile(profile => run(profile, destinations, {
  virtual:true, init:installHost,
}));
