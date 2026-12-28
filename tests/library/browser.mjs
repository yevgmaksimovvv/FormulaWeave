import './exchange.mjs';
import './destinations.mjs';
import assert from 'node:assert/strict';
import {freshProfile, run} from './driver.mjs';
import {appearanceChecks} from './appearance.mjs';
import {installHost, wordAndLibrary} from './word.mjs';
import {checkContrast} from './contrast.mjs';
import {focusChecks} from './focus.mjs';
import {libraryDocx} from './docx.mjs';
import {loading, invalidProfile, concurrentLoad, interruptedImport, noScheduler, reloadFocus, modalDuringImport} from './loading.mjs';
import {browserPicker, overlappingPickers} from './picker.mjs';
import {saveCurrent, mixedSources, wordSelection, recoveryChecks} from './recovery.mjs';
import {encodeLibrary} from '../../src/library/catalog.js';
import {parseFormula} from '../../src/core/index.js';

const source = '  \\frac{\\sqrt{x+1}}{y-2}  ';
const entry = {name:'Дробь с корнем', format:'latex', source, variant:'bold', color:'#245BBC'};
const plain = (name, source) => ({name, source, format:'latex', color:null, variant:null});
const active = '[aria-pressed="true"]';
let backup;

async function author(ui) {
  const {page, find, click, press, set} = ui;
  assert.equal(await page.evaluate(() => window.testEditor), undefined);
  assert.deepEqual(await ui.names(), []);
  assert.ok(await find('.fw-save').isDisabled());
  assert.equal(await page.getByRole('button', { name: 'В библиотеку', exact: true })
    .and(page.locator('.fw-save')).innerText(), 'В библиотеку');
  await find('#format').selectOption('latex');
  await set(source);
  await click('.fw-style-toggle');
  await find('.fw-style-toggle').focus();
  await press('Tab', 'ArrowRight', 'Enter', 'Tab', 'ArrowRight', 'Space');
  assert.equal(await find('.fw-faces ' + active).getAttribute('aria-label'), 'Полужирное');
  assert.equal(await find('.fw-colors ' + active).getAttribute('aria-label'), 'Синий');
  await press('Tab', 'Tab');
  assert.ok(await find('.fw-save').evaluate(el => el === document.activeElement));
  await press('Alt+1', 'Control+z');
  assert.equal(await find('.fw-colors ' + active).count(), 0);
  await press('Control+y');
  assert.equal(await find('.fw-colors ' + active).count(), 1);
  // The field edits the base only. Its glyphs are checked against OMML below.
  assert.equal(await find('#editor').evaluate(el => el.value), source.trim());
  assert.equal(await ui.source(), '\\textcolor[HTML]{245BBC}{\\mathbf{' + source.trim() + '}}');
  await click('#original');
  const xml = await ui.source();
  assert.equal((xml.match(/<w:color w:val="245BBC"\/>/g) ?? []).length, 6);
  assert.equal((xml.match(/<m:sty m:val="b"\/>/g) ?? []).length, 6);
  await find('#format').selectOption('latex');
  await click('#restore');
  assert.equal(await ui.source(), source);
  await click('#undo');
  await ui.widths();
  await ui.audit('style-1149');
  await page.setViewportSize({width:360, height:800});
  await ui.audit('style-360');
  for (const target of ['ascii', 'docs', 'word']) {
    await find('#target').selectOption(target);
    await click('#copyAs');
    await find('#dialog[open]').waitFor();
    assert.match(await find('#dialogBody').innerText(), target === 'ascii' ? /цвет/ : /структур|оформлен/);
    await press('Escape');
  }
  assert.deepEqual(await page.evaluate(() => navigator.clipboard.writes), []);
  await ui.save(entry.name);
  await click('.fw-save');
  await find('.fw-name input').fill('дробь  с КОРНЕМ');
  await press('Enter');
  await find('.fw-error').filter({hasText:'занято'}).waitFor();
  await press('Escape');
  await set('x+99');
  await ui.library();
  backup = await ui.download();
  assert.deepEqual(JSON.parse(backup).items, [entry]);
  console.log('Оформление, клавиатура, точный исходник и предупреждения OK');
}

async function reopen(ui, open) {
  const {page, find, click, press, names} = ui;
  assert.equal(await ui.source(), '');
  await ui.library();
  assert.deepEqual(await names(), [entry.name]);
  await ui.insert();
  await click('.fw-style-toggle');
  await click('.fw-reset');
  assert.equal(await ui.source(), source);
  await click('#undo');
  await click('#redo');
  assert.equal(await ui.source(), source);
  await ui.set('x+99');
  await click('[data-variant=italic]');
  await ui.save('Исправленная');
  await ui.library();
  assert.deepEqual(JSON.parse(await ui.download()).items.map(item => item.source), ['x+99', source]);
  const query = find('.fw-query input');
  await query.fill('КОРНЕМ');
  assert.deepEqual(await names(), [entry.name]);
  await query.fill('x+99');
  assert.deepEqual(await names(), ['Исправленная']);
  await query.fill('');
  await find('.fw-more').last().click();
  await click('.fw-record-actions button:nth-child(2)');
  await press('Escape');
  assert.equal(JSON.parse(await ui.download()).items[1].source, source);
  await find('.fw-more').last().click();
  await click('.fw-record-actions button:nth-child(2)');
  await ui.confirm();
  assert.equal(JSON.parse(await ui.download()).items[1].source, 'x+99');
  await find('.fw-more').first().click();
  await click('.fw-record-actions button:first-child');
  await find('.fw-name input').fill('Правка');
  await ui.confirm();
  assert.deepEqual(await names(), ['Правка',entry.name]);
  await find('.fw-more').first().click();
  await click('.fw-remove');
  await ui.confirm();
  assert.deepEqual(await names(), [entry.name]);
  await click('.fw-deleted button');
  await find('.fw-item h2').filter({hasText:'Правка'}).waitFor();
  assert.deepEqual(await names(), ['Правка',entry.name]);

  const other = await open();
  await other.set('z+1');
  await other.save('Другая вкладка');
  await ui.edit();
  await click('.fw-save');
  await find('.fw-name input').fill('Устаревший черновик');
  await press('Enter');
  await find('.fw-error').filter({hasText:'другом окне'}).waitFor();
  await press('Escape');
  await ui.library();
  await click('.fw-info button');
  await find('.fw-item h2').filter({hasText:'Другая вкладка'}).waitFor();
  assert.deepEqual(await names(), ['Другая вкладка','Правка',entry.name]);
  await page.setViewportSize({width:360,height:800});
  await ui.audit('list-360');
  console.log('Повторное открытие профиля, обновление, удаление и конфликт двух окон OK');
}

await freshProfile(async profile => {
  await run(profile, author);
  await run(profile, reopen);
});

async function transfer(ui) {
  const {find, page, press, click, names, upload} = ui;
  await ui.library();
  await upload(backup);
  await pressAfterDialog(ui, 'Escape');
  assert.deepEqual(await names(), []);
  await upload(backup);
  await ui.confirm();
  assert.deepEqual(await names(), [entry.name]);
  await upload(backup);
  await ui.message(/уже есть/);
  const items = [plain(entry.name, 'z+2'), plain(entry.name + ' (2)', 'x'.repeat(120))];
  await upload(await encodeLibrary(items));
  await find('.fw-import').filter({hasText:'Дробь с корнем (3)'}).waitFor();
  await ui.audit('import');
  await ui.confirm();
  assert.deepEqual(await names(), [entry.name + ' (3)',entry.name + ' (2)',entry.name]);
  await ui.widths();
  await ui.audit('list-long');
  await page.setViewportSize({width:360,height:800});
  await ui.audit('list-long-360');
  const before = await ui.download();
  const file = JSON.parse(backup);
  for (const [invalid, error] of [
    ['{', /Проверьте файл/], [Buffer.from([0xff]), /UTF-8/],
    [JSON.stringify({...file, version:999}), /версия/],
    [backup.replace('y-2','y-3'), /Контрольная сумма/],
    [JSON.stringify({...file, items:[{...entry, tree:{}}]}), /Проверьте файл/],
    [await encodeLibrary([plain('Формула', '\\href{https://example.invalid}{x}')]), /исполняемых/],
    [await encodeLibrary([plain('Первая','x+2'), plain('Вторая','\\frac{x}{}')]), /знаменат/],
    [' '.repeat(2*1024*1024+1), /2 МБ/],
  ]) {
    await upload(invalid);
    await ui.message(error);
    assert.ok(!(await find('.fw-dialog').isVisible()));
  }
  assert.equal(await ui.download(), before);
  await ui.edit();
  await click('#templates');
  await page.getByRole('button',{name:'Степень', exact:true}).click();
  await page.keyboard.type('a+b');
  await press('Tab','2');
  const grouped = await ui.source();
  assert.deepEqual(parseFormula(grouped, 'latex').tree, parseFormula('(a+b)^2','latex').tree);
  await ui.save('Основание');
  await click('#clear');
  await ui.library();
  await ui.insert();
  assert.equal(await ui.source(), grouped);
  await click('#clear');
  await find('#format').selectOption('auto');
  await ui.set('<math><mi>AB</mi><mo>+</mo><mi>x</mi></math>');
  await press('Alt+1','End');
  await page.keyboard.type('+1');
  assert.match(await find('#warning').innerText(), /структур/);
  await ui.save('Проверить');
  await click('#clear');
  await ui.library();
  assert.equal(JSON.parse(await ui.download()).items[0].review, true);
  await ui.insert();
  await find('#target').selectOption('mathml');
  await click('#copyAs');
  await find('#dialogBody').filter({hasText:/структур/}).waitFor();
  assert.deepEqual(await page.evaluate(() => navigator.clipboard.writes), []);
  await press('Escape');
  console.log('Перенос, безопасное слияние, отклонение повреждённых файлов и сохранение предупреждений OK');
}

async function pressAfterDialog(ui, key) {
  await ui.find('.fw-dialog[open]').waitFor();
  await ui.press(key);
  await ui.find('.fw-dialog').waitFor({state:'hidden'});
}

async function memory(ui) {
  await ui.set('a+1');
  await ui.save('Локально');
  await ui.message(/только в этом окне/);
  await ui.library();
  assert.match(await ui.find('.fw-info').textContent(), /до закрытия/);
  await ui.audit('memory');
  const temp = await ui.download();
  await ui.page.reload();
  await ui.library();
  assert.deepEqual(await ui.names(), []);
  await ui.upload(temp);
  await ui.confirm();
  assert.deepEqual(await ui.names(), ['Локально']);
  console.log('Запрет хранилища и перенос из временной библиотеки OK');
}

async function blocked(ui) {
  await ui.set('z+1');
  await ui.save('Новая');
  await ui.library();
  assert.match(await ui.find('.fw-info').textContent(), /до закрытия/);
  assert.deepEqual(await ui.names(), ['Новая',entry.name]);
  await ui.page.reload();
  await ui.library();
  await ui.find('.fw-item').waitFor();
  assert.deepEqual(await ui.names(), [entry.name]);
  console.log('Отказ записи сохраняет старый профиль OK');
}

await freshProfile(profile => run(profile, transfer));
await freshProfile(async profile => {
  await run(profile, memory, {init:() => {
    Object.defineProperty(window, 'indexedDB', {get() {throw new DOMException('Denied', 'SecurityError');}});
  }});
  await run(profile, async ui => {
    assert.deepEqual(await ui.names(), []);
    await ui.library();
    await ui.upload(backup);
    await ui.confirm();
  });
  await run(profile, blocked, {init:() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(...args) {
      if (args[1] === 'readwrite') throw new DOMException('Full', 'QuotaExceededError');
      return transaction.apply(this, args);
    };
  }});
});

async function simulatedHost(ui) {
  const {page, click, find, names, press} = ui;
  await page.evaluate(input => {
    const editor = window.testEditor;
    const source = 'q+4';
    editor.setDraft(source, 'latex', {context:'doc.42', warnings:['Примечание документа']});
    const key = editor.getDraftKey();
    if (!Object.isFrozen(key) || Reflect.ownKeys(key).length) throw Error('Ключ содержит данные');
    editor.setViewFormat('mathml');
    if (editor.getDraftKey() !== key) throw Error('Смена представления изменила ключ');
    editor.setViewFormat('latex');
    editor.setDraft(source, 'latex', {context:'word.1'});
    if (editor.getDraftKey() === key) throw Error('Совпали ключи двух черновиков');
    editor.undo();
    if (editor.getDraftKey() !== key) throw Error('Отмена не вернула ключ');
    window.mode = 'cancel';
    window.saved = '';
    window.writes = 0;
    window.showOpenFilePicker = async options => {
      if (!options.excludeAcceptAllOption || options.multiple) throw Error('Неверные параметры открытия');
      if (window.mode === 'cancel') throw new DOMException('Cancel', 'AbortError');
      if (window.mode === 'deny') throw new DOMException('Denied', 'SecurityError');
      return [{name:'test.json', getFile:async () => new File([input], 'test.json')}];
    };
    window.showSaveFilePicker = async options => {
      if (!options.excludeAcceptAllOption || !options.suggestedName.endsWith('.json')) throw Error('Неверный формат');
      if (window.mode === 'cancel') throw new DOMException('Cancel', 'AbortError');
      if (window.mode === 'deny') throw new DOMException('Denied', 'SecurityError');
      return {
        name:'test.json', getFile:async () => new Blob([window.mode === 'busy' ? 'existing' : window.saved]),
        createWritable:async () => {
          window.writes++;
          return {write:async data => {window.saved=data;}, close:async () => {}};
        },
      };
    };
  }, backup);
  const open = () => click('.fw-transfer button:first-child');
  const save = () => click('.fw-transfer button:nth-child(2)');
  const mode = value => page.evaluate(mode => {window.mode=mode;}, value);
  const snapshot = () => page.evaluate(() => window.testEditor.getDraft());
  await click('.fw-style-toggle');
  await click('[data-variant=italic]');
  assert.equal((await snapshot()).context, 'doc.42');
  await ui.save('Из документа');
  await ui.library();
  await open();
  assert.deepEqual(await names(), ['Из документа']);
  await mode('deny');
  await open();
  await ui.message(/разрешение на чтение/);
  await mode('ok');
  await open();
  await ui.confirm();
  assert.deepEqual(await names(), [entry.name,'Из документа']);
  await ui.insert();
  await pressAfterDialog(ui, 'Escape');
  assert.equal((await snapshot()).context, 'doc.42');
  await ui.insert();
  await ui.confirm();
  assert.equal((await snapshot()).context, null);
  await click('#undo');
  assert.equal((await snapshot()).context, 'doc.42');
  assert.equal(await find('[data-variant=italic]').getAttribute('aria-pressed'), 'true');
  await click('#redo');
  await click('.fw-reset');
  assert.equal((await snapshot()).source, source);
  await click('.fw-save');
  await find('.fw-name input').fill('Старая цель');
  await page.evaluate(() => window.testEditor.setDraft('z+1', 'latex', {context:'word.7'}));
  await press('Enter');
  await find('.fw-error').filter({hasText:'изменилась'}).waitFor();
  await press('Escape');
  await ui.library();
  await mode('busy');
  await save();
  await ui.message(/новый файл/);
  await mode('cancel');
  await save();
  await mode('deny');
  await save();
  await find('.fw-dialog textarea').waitFor();
  assert.equal(JSON.parse(await find('.fw-dialog textarea').inputValue()).items.length, 2);
  await press('Escape');
  assert.equal(await page.evaluate(() => window.writes), 0);
  await mode('ok');
  await save();
  await ui.message(/копия сохранена/);
  assert.equal(await page.evaluate(() => window.writes), 1);
  const file = await page.evaluate(() => window.saved);
  assert.doesNotMatch(file, /doc\.42|word\.7|Примечание документа|Старая цель/);
  assert.equal(JSON.parse(file).items[1].review, true);
  console.log('Ключи истории, привязки и имитация диалогов хоста OK');
}

await freshProfile(profile => run(profile, simulatedHost, {virtual:true}));

await freshProfile(profile => run(profile, appearanceChecks));
await freshProfile(profile => run(profile, wordAndLibrary, {virtual:true, init:installHost}));
for (const [theme, width] of [['dark',320], ['light',720], ['dark',1200]]) {
  await freshProfile(profile => run(profile, ui => checkContrast(ui, theme, width)));
}

await freshProfile(profile => run(profile, focusChecks));
await freshProfile(profile => run(profile, libraryDocx));
for (const virtual of [false,true]) await freshProfile(profile => run(profile, saveCurrent, {virtual}));
await freshProfile(profile => run(profile, mixedSources));
await freshProfile(profile => run(profile, mixedSources, {virtual:true, init:wordSelection}));
await freshProfile(profile => run(profile, recoveryChecks, {virtual:true}));

for (const check of [loading, invalidProfile, concurrentLoad, interruptedImport, noScheduler]) {
  await freshProfile(profile => run(profile, check, {virtual:check === invalidProfile}));
}

for (const changed of [false,true]) {
  await freshProfile(profile => run(profile, (ui, open) => reloadFocus(ui, open, changed)));
}
await freshProfile(profile => run(profile, browserPicker));
await freshProfile(profile => run(profile, overlappingPickers, {virtual:true}));

for (const invalid of [false,true]) await freshProfile(profile => run(profile, ui => modalDuringImport(ui, invalid)));
