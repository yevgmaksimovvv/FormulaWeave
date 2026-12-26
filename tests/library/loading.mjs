import assert from 'node:assert/strict';
import {encodeLibrary} from '../../src/library/catalog.js';
import {expressions, seed} from './profiles.mjs';

const waiting = ui => ui.page.waitForFunction(() => !!window.resumeCheck, undefined, {polling:10});
const finish = ui => ui.page.evaluate(() => window.resumeCheck());
const fields = ui => ui.page.evaluate(() => ({
  formula:document.querySelector('#source').value,
  focus:document.activeElement.id,
  sink:document.getElementById('editor').shadowRoot.activeElement?.getAttribute('part'),
  editorSave:document.querySelector('.fw-save').disabled,
  panelSave:document.querySelector('.fw-search button').disabled,
  rows:document.querySelectorAll('.fw-item').length,
  counter:document.querySelector('.fw-count').textContent,
  loading:document.querySelector('.fw-items').getAttribute('aria-busy'),
}));
const message = (ui, pattern) => ui.find('.fw-info p').filter({hasText:pattern}).waitFor({state:'attached'});

// Hold one background task at a deterministic record boundary. A paused
// Playwright clock also holds the independent watchdog; its normal and failed
// scheduler paths are exercised separately, with no speed assertions.
function pauseFirstTask() {
  const post = scheduler.postTask.bind(scheduler);
  window.libraryTurns = [];
  scheduler.postTask = (task, options) => {
    if (options?.priority !== 'background') return post(task, options);
    window.libraryTurns.push(document.querySelectorAll('.fw-item').length);
    if (window.libraryTurns.length !== 1) return post(task,options);
    return new Promise(resolve => {
      window.resumeCheck = () => {task();resolve();};
    });
  };
}

async function pauseTimers(page) {
  const time = Date.UTC(2026,0,1);
  await page.clock.install({time:new Date(time)});
  await page.clock.pauseAt(new Date(time+1000));
}

async function holdLoad(ui, items) {
  const {page} = ui;
  await seed(page, await encodeLibrary(items));
  await pauseTimers(page);
  await page.addInitScript(pauseFirstTask);
  await page.reload({waitUntil:'domcontentloaded'});
  await waiting(ui);
  await message(ui,/Открываем библиотеку/);
  assert.deepEqual(await ui.names(),[]);
}

export async function loading(ui) {
  const {page, press, find} = ui;
  await holdLoad(ui,expressions(100,true));
  await page.keyboard.type('x+1');
  const first = await fields(ui);
  assert.deepEqual(first, {
    formula:'x+1', focus:'editor', sink:'keyboard-sink', editorSave:true, panelSave:true,
    rows:0, counter:'', loading:'true',
  });
  await ui.library();
  await find('.fw-query input').fill('Пример 77');
  assert.equal((await fields(ui)).counter,'');
  assert.ok(await find('.fw-transfer button').first().isDisabled());
  await ui.edit();
  await press('Alt+1','End');
  await page.keyboard.type('+2');
  await finish(ui);
  await message(ui,/Хранится в этом профиле/);
  const completed = await fields(ui);
  assert.deepEqual(completed, {
    formula:'x+1+2', focus:'editor', sink:'keyboard-sink', editorSave:false, panelSave:false,
    rows:1, counter:'Найдено 1 из 100', loading:'false',
  });
  const snapshots = await page.evaluate(() => window.libraryTurns);
  assert.ok(snapshots.length >= 3 && snapshots.every(count => count === 0));
  await page.clock.resume();
  await ui.save('Новая формула');
  await ui.library();
  const data = JSON.parse(await ui.download()).items;
  assert.equal(data.length,101);
  assert.equal(data[0].source,'x+1+2');
  assert.deepEqual(data.slice(1),expressions(100,true));
  console.log('Ввод и фокус во время проверки, поиск и сохранение готовой библиотеки OK');
}

export async function invalidProfile(ui) {
  const {page, find} = ui;
  const items = expressions(200);
  items.at(-1).source = '\\frac{x}{}';
  await holdLoad(ui,items);
  await page.evaluate(() => window.testEditor.setDraft('u+3','latex',{context:'doc.private'}));
  await ui.press('Alt+1','End');
  await page.keyboard.type('+4');
  const before = await page.evaluate(() => window.testEditor.getDraft());
  await finish(ui);
  await message(ui,/Не удалось прочитать/);
  assert.deepEqual(await page.evaluate(() => window.testEditor.getDraft()),before);
  assert.equal(before.context,'doc.private');
  assert.equal((await fields(ui)).focus,'editor');
  assert.ok(await find('.fw-save').isEnabled());
  await page.clock.resume();
  await ui.library();
  assert.deepEqual(await ui.names(),[]);
  assert.doesNotMatch(await find('#library').innerText(),/Пример|doc\.private|u\+3/);
  assert.ok(await find('.fw-transfer button').last().isDisabled());
  await ui.edit();
  await ui.save('Только в памяти');
  await ui.library();
  assert.deepEqual(await ui.names(),['Только в памяти']);
  await page.reload();
  await waiting(ui);
  await finish(ui);
  await message(ui,/Не удалось прочитать/);
  assert.deepEqual(await ui.names(),[]);
  assert.equal(await ui.source(),'');
  console.log('Повреждение в записи 200, без частичной публикации, потери черновика и записи в профиль OK');
}

export async function concurrentLoad(ui, open) {
  const peer = await open();
  await holdLoad(ui,expressions(100));
  await seed(peer.page,await encodeLibrary(expressions(2)));
  await finish(ui);
  await message(ui,/В другом окне/);
  await ui.page.clock.resume();
  await ui.library();
  assert.deepEqual(await ui.names(),[]);
  await ui.click('.fw-info button');
  await message(ui,/Хранится в этом профиле/);
  assert.deepEqual(await ui.names(),['Пример 1','Пример 2']);
  assert.ok(await ui.find('.fw-transfer button').first().isEnabled());
  console.log('Изменение базы во время проверки и повторное чтение OK');
}

export async function interruptedImport(ui) {
  const {page, find} = ui;
  const data = await encodeLibrary(expressions(100));
  await ui.set('z+7');
  await ui.save('Действующая');
  await ui.library();
  await pauseTimers(page);
  await page.evaluate(pauseFirstTask);
  await ui.upload(data);
  await waiting(ui);
  await message(ui,/Проверяем файл/);
  assert.deepEqual(await ui.names(),['Действующая']);
  assert.ok(await find('.fw-save').isDisabled());
  assert.ok(await find('.fw-search button').isDisabled());
  assert.ok(await find('.fw-dialog').isHidden());
  await ui.edit();
  await ui.press('Alt+1','End');
  await page.keyboard.type('+8');
  assert.ok(await find('.fw-save').isEnabled());
  await ui.library();
  await finish(ui);
  await page.clock.resume();
  assert.ok(await find('.fw-dialog').isHidden());
  assert.deepEqual(await ui.names(),['Действующая']);
  const invalid = expressions(100);
  invalid.at(-1).source = '\\input{test}';
  await ui.upload(await encodeLibrary(invalid));
  await ui.message(/исполняемых/);
  assert.deepEqual(await ui.names(),['Действующая']);
  await ui.upload(data);
  await find('.fw-dialog[open]').waitFor();
  assert.deepEqual(await ui.names(),['Действующая']);
  await ui.confirm();
  const items = JSON.parse(await ui.download()).items;
  assert.deepEqual(items.slice(0,100),expressions(100));
  assert.equal(items[100].source,'z+7');
  await ui.edit();
  assert.equal(await ui.source(),'z+7+8');
  console.log('Смена раздела отменяет отложенный импорт, повтор и повреждение безопасны OK');
}

export async function noScheduler(ui) {
  const {page, find} = ui;
  assert.deepEqual(await ui.names(),[]);
  await seed(page,await encodeLibrary(expressions(100)));
  await page.addInitScript(() => Object.defineProperty(window, 'scheduler', {value:undefined}));
  await page.reload();
  await message(ui,/Хранится в этом профиле/);
  assert.equal((await ui.names()).length,12);
  await page.keyboard.type('a+1');
  assert.ok(await find('.fw-save').isEnabled());
  await ui.library();
  assert.deepEqual(JSON.parse(await ui.download()).items,expressions(100));
  console.log('Независимый профиль и полная проверка без scheduler API OK');
}

export async function reloadFocus(ui, open, changed) {
  const {page, find, click, press} = ui;
  const items = expressions(3);
  await seed(page, await encodeLibrary(items));
  await page.reload();
  await message(ui, /Хранится в этом профиле/);
  const peer = await open();
  const newer = expressions(70);
  if (changed) newer[0].source = 'z+8';
  else [newer[0],newer[1]] = [newer[1],newer[0]];
  await seed(peer.page, await encodeLibrary(newer));

  await ui.set('x+7');
  await ui.library();
  await click('.fw-search button');
  await find('.fw-name input').fill('Изменение');
  await press('Enter');
  await find('.fw-error').filter({hasText:'другом окне'}).waitFor();
  await press('Escape');
  await pauseTimers(page);
  await page.evaluate(pauseFirstTask);
  await click('.fw-info button');
  await waiting(ui);
  const search = find('.fw-query input');
  assert.ok(await search.evaluate(el => el === document.activeElement));
  await press('Tab');
  const first = find('.fw-insert').first();
  assert.ok(await first.evaluate(el => el === document.activeElement));
  const label = await first.getAttribute('aria-label');
  await finish(ui);
  await message(ui,/Хранится в этом профиле/);
  await page.clock.resume();
  if (changed) {
    assert.ok(await search.evaluate(el => el === document.activeElement));
  } else {
    assert.equal(await find('.fw-insert:focus').getAttribute('aria-label'), label);
    assert.ok(await find('.fw-insert').nth(1).evaluate(el => el === document.activeElement));
  }
  assert.equal(await ui.source(),'x+7');
  assert.deepEqual(JSON.parse(await ui.download()).items, newer);
  console.log('Фокус после повторного чтения списка OK', changed ? 'запись изменилась' : 'запись переместилась');
}

export async function modalDuringImport(ui, invalid) {
  const {page, find, press} = ui;
  const items = expressions(70);
  if (invalid) items.at(-1).source = '\\frac{x}{}';
  await ui.set('x+7');
  await ui.library();
  await pauseTimers(page);
  await page.evaluate(pauseFirstTask);
  await ui.upload(await encodeLibrary(items));
  await waiting(ui);
  await find('#guide').focus();
  if (!invalid) {
    await press('Enter');
    await find('#dialog[open]').waitFor();
  } else {
    // A different module's dialog need not share the editor dialog's ID.
    await page.evaluate(() => {
      const dialog = document.createElement('dialog');
      const button = document.createElement('button');
      button.textContent = 'Проверка';
      dialog.append(button);
      document.body.append(dialog);
      dialog.showModal();
    });
  }
  await page.evaluate(() => {window.focusBefore = document.activeElement;});
  assert.equal(await find('dialog[open]').count(),1);
  await finish(ui);
  await message(ui,/Импорт отменён/);
  await page.clock.resume();
  assert.ok(await page.evaluate(() => window.focusBefore === document.activeElement &&
    !!document.activeElement.closest('dialog[open]')));
  assert.equal(await find('dialog[open]').count(),1);
  assert.ok(await find('.fw-dialog').isHidden());
  assert.ok(await find('#notification').isHidden());
  await press('Escape');
  await find('dialog[open]').waitFor({state:'detached'});
  assert.ok(await find('#guide').evaluate(el => el === document.activeElement));
  assert.match(await find('.fw-info').innerText(),/Импорт отменён/);
  assert.equal(await ui.source(),'x+7');
  assert.deepEqual(await ui.names(),[]);
  await ui.upload(await encodeLibrary(expressions(1)));
  await ui.confirm();
  assert.deepEqual(await ui.names(),['Пример 1']);
  console.log('Чужой диалог и его фокус сохранены при завершении импорта OK',invalid ? 'отказ' : 'успех');
}
