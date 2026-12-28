import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {freshProfile, run} from './driver.mjs';
import {installHost} from './word.mjs';

// Keep the v1 fixture independent of the current writer.
function legacy(items) {
  const payload = {application:'FormulaWeave', version:1, items};
  const checksum = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return JSON.stringify({...payload, checksum}, null, 2) + '\n';
}

function profile(path, virtual) {
  const common = {name:'Общая', format:'latex', source:'a+1', variant:null, color:null};
  const local = {...common, name:'Задача', source:virtual ? 'b+2' : 'c+3'};
  const styled = {...common, name:virtual ? 'Из Word' : 'Из браузера',
    source:virtual ? '  x+5  ' : '  y+7  ', variant:'bold', color:'#245BBC', review:true};
  return {path, virtual, items:[styled, common, local]};
}

function session({path, virtual, init}, check) {
  return run(path, async ui => {
    await ui.library();
    assert.equal(await ui.find('#library .fw-profile').innerText(),
      virtual ? 'Профиль надстройки Word' : 'Профиль браузера');
    assert.deepEqual(await ui.find('.fw-transfer button').allTextContents(),
      ['Перенести библиотеку','Создать резервную копию']);
    if (!virtual) return check(ui, ui.upload, ui.download);

    // Stand in for the two native file pickers only.
    async function upload(text) {
      await ui.page.evaluate(data => {
        window.showOpenFilePicker = async () => [{
          name:'library.json', getFile:async () => new File([data], 'library.json'),
        }];
      }, text);
      await ui.click('.fw-transfer button:first-child');
    }
    async function download() {
      await ui.page.evaluate(() => {
        window.saved = '';
        window.showSaveFilePicker = async () => ({
          name:'library.json', getFile:async () => new Blob([window.saved]),
          createWritable:async () => ({write:async data => {window.saved=data;}, close:async () => {}}),
        });
      });
      await ui.click('.fw-transfer button:nth-child(2)');
      await ui.message(/копия сохранена/);
      return ui.page.evaluate(() => window.saved);
    }
    return check(ui, upload, download);
  }, {virtual, init});
}

async function exchange(file, word) {
  const browser = profile(file, false);
  const host = profile(word, true);
  for (const side of [browser, host]) {
    await session(side, async (ui, upload, download) => {
      assert.deepEqual(await ui.names(), []);
      await upload(legacy(side.items));
      await ui.confirm();
      side.copy = await download();
      assert.equal(JSON.parse(side.copy).version, 1);
      assert.deepEqual(JSON.parse(side.copy).items, side.items);
    });
  }

  for (const [to, from] of [[host,browser],[browser,host]]) {
    const [styled, , conflict] = from.items;
    const additions = [styled, {...conflict, name:'Задача (2)'}];
    const expected = [...additions, ...to.items];
    await session(to, async (ui, upload, download) => {
      await upload(from.copy.replace('a+1','a+9'));
      await ui.message(/Контрольная сумма/);
      assert.ok(await ui.find('.fw-dialog').isHidden());
      assert.deepEqual(await ui.names(), to.items.map(x => x.name));
      await upload(from.copy);
      const dialog = ui.find('.fw-dialog[open]');
      assert.equal(await dialog.locator('h2').innerText(), 'Перенести библиотеку?');
      assert.equal(await dialog.locator('.fw-merge-counts').innerText(),
        'В файле — 3. Добавится — 2. Совпадений — 1. Конфликтов имён — 1.');
      assert.deepEqual(await dialog.locator('.fw-import li strong').allTextContents(), additions.map(x => x.name));
      assert.equal(await dialog.locator('.fw-dialog-actions .primary').innerText(), 'Объединить');
      if (to.virtual) await ui.press('Escape');
      else await dialog.getByRole('button',{name:'Отмена', exact:true}).click();
      await dialog.waitFor({state:'hidden'});
      assert.equal(await download(), to.copy);
    });
    await session(to, async (ui, upload, download) => {
      assert.equal(await download(), to.copy);
      await upload(from.copy);
      await ui.confirm();
      assert.deepEqual(await ui.names(), expected.map(x => x.name));
      await upload(to.copy);
      await ui.message(/уже есть/);
      assert.ok((await ui.find('#notification').innerText()).includes(
        'В файле — 3. Добавится — 0. Совпадений — 3. Конфликтов имён — 0.'));
      assert.ok(await ui.find('.fw-dialog').isHidden());
    });
    await session(to, async (ui, upload, download) => {
      assert.deepEqual(JSON.parse(await download()).items, expected);
      await ui.find('.fw-more').first().click();
      assert.equal(await ui.find('.fw-summary textarea').inputValue(), styled.source);
      assert.match(await ui.find('.fw-summary .fw-caution').innerText(), /возможных потерях/);
    });
  }
  console.log('Обмен копиями v1 между независимыми профилями браузера и имитации Word OK');
}

await freshProfile(file => freshProfile(word => exchange(file, word)));

await freshProfile(file => freshProfile(async word => {
  const original = {name:'Дробь', format:'latex', source:'\\frac{x}{2}', variant:null, color:null};
  const edited = {...original, name:'Вариант', source:'\\frac{x}{5}'};
  const browser = {path:file, virtual:false};
  const host = {path:word, virtual:true, init:installHost};
  let backup;
  await run(file, async ui => {
    await ui.find('.fw-recovery[data-ready=yes]').waitFor();
    await ui.find('#format').selectOption(original.format);
    await ui.set(original.source);
    await ui.find('.fw-recovery summary').filter({hasText:'Сохранено локально'}).waitFor();
  });
  await run(file, async ui => {
    assert.equal(await ui.source(), '');
    await ui.click('.fw-recovery summary');
    await ui.click('.fw-draft-open');
    await ui.page.waitForFunction(s => document.querySelector('#source').value === s, original.source);
    assert.equal(await ui.find('#format').inputValue(), original.format);
    await ui.save(original.name);
    await ui.click('.fw-recovery summary');
    await ui.click('.fw-draft-delete');
    await ui.find('.fw-recovery summary').filter({hasText:'Удалено.'}).waitFor();
    assert.equal(await ui.source(), original.source);
    await ui.library();
    backup = await ui.download();
    assert.deepEqual(JSON.parse(backup).items, [original]);
  });
  await session(host, async (ui, upload, download) => {
    assert.deepEqual(await ui.names(), []);
    await upload(backup);
    await ui.confirm();
    await ui.insert();
    assert.equal(await ui.source(), original.source);
    await ui.set(edited.source);
    await ui.save(edited.name);
    await ui.library();
    assert.deepEqual(JSON.parse(await download()).items, [edited, original]);
    assert.deepEqual(await ui.page.evaluate(() => window.chrome.webview.calls.map(c => c.action)), ['selection']);
  });
  await session(browser, async (ui, upload, download) => {
    assert.equal(await download(), backup);
    await ui.edit();
    await ui.find('.fw-recovery[data-ready=yes] summary').filter({hasText:'На этом устройстве'}).waitFor();
  });
  console.log('Восстановление после закрытия, очистка черновика, перенос в имитацию Word и независимая правка копии OK');
}));
