import assert from 'node:assert/strict';
import {encodeLibrary} from '../../src/library/catalog.js';

function installDelayedPicker({stage, rejectFirst, contents}) {
  const tasks = [];
  window.choices = tasks;
  window.showOpenFilePicker = async () => {
    const index = tasks.length;
    const pending = Promise.withResolvers();
    const record = {getFile:0, read:0, finish:pending.resolve};
    tasks.push(record);
    async function waitForStep(step) {
      if (step !== stage) return;
      record.paused = true;
      await pending.promise;
      if (!index && rejectFirst) throw new DOMException('Unavailable','NotFoundError');
    }
    await waitForStep('picker');
    return [{
      name:'test.json',
      async getFile() {
        record.getFile++;
        await waitForStep('file');
        const file = new File([contents[index]], 'test.json', {type:'application/json'});
        const bytes = file.arrayBuffer.bind(file);
        file.arrayBuffer = async () => {
          record.read++;
          await waitForStep('bytes');
          return bytes();
        };
        return file;
      },
    }];
  };
}

export async function overlappingPickers(ui) {
  const {page, find, press} = ui;
  const open = find('.fw-transfer button').first();
  const search = find('.fw-query input');
  const modal = find('.fw-dialog');
  const data = (name, source) => encodeLibrary([{name, source, format:'latex', variant:null, color:null}]);
  const contents = await Promise.all([data('Первая','a+1'),data('Вторая','b+2')]);

  async function begin(index) {
    await open.click();
    await page.waitForFunction(i => window.choices[i]?.paused, index);
    assert.ok(await open.isDisabled());
    assert.equal(await find('.fw-items').getAttribute('aria-busy'),'true');
  }
  async function release(index) {
    await page.evaluate(async i => {
      window.choices[i].finish();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, index);
  }
  async function unchanged() {
    assert.equal(await ui.source(),'x+1+2');
    assert.ok(await find('#notification').isHidden());
    assert.deepEqual(await page.evaluate(() => navigator.clipboard.writes),[]);
  }

  await ui.set('a+3');
  await ui.save('Исходная');
  await ui.library();
  for (const [stage, order, rejectFirst] of [
    ['picker','old-first',false], ['picker','new-first',true],
    ['file','alone',false], ['file','alone',true],
    ['file','old-first',false], ['file','old-first',true],
    ['file','new-first',false], ['bytes','old-first',false],
    ['bytes','new-first',true], ['file','confirmed',true], ['file','confirmed',false],
  ]) {
    await page.evaluate(installDelayedPicker, {stage, rejectFirst, contents});
    await ui.edit();
    await ui.set('x+1');
    await ui.library();
    await begin(0);
    await ui.edit();
    await press('Alt+1','End');
    await page.keyboard.type('+2');
    await ui.library();
    assert.ok(await open.isEnabled());
    if (order === 'alone') {
      await search.focus();
      await release(0);
      assert.ok(await modal.isHidden());
      assert.ok(await open.isEnabled());
      assert.ok(await search.evaluate(el => el === document.activeElement));
    } else {
      await begin(1);
      await search.focus();
      if (order === 'old-first') {
        await release(0);
        await unchanged();
        assert.ok(await open.isDisabled());
        assert.equal(await find('.fw-items').getAttribute('aria-busy'),'true');
        assert.ok(await modal.isHidden());
        assert.ok(await search.evaluate(el => el === document.activeElement));
      }
      await release(1);
      await find('.fw-dialog[open]').waitFor();
      assert.deepEqual(await find('.fw-import strong').allTextContents(),['Вторая']);
      if (order === 'confirmed') {
        await ui.confirm();
        await search.fill('вто');
        if (await find('#notice-dismiss').isVisible()) await ui.click('#notice-dismiss');
        await release(0);
        assert.ok(await modal.isHidden());
        assert.deepEqual(await ui.names(),['Вторая']);
        assert.ok(await search.evaluate(el => el === document.activeElement));
        await search.fill('');
        // Restore the same fixture for the next order without touching other data.
        await find('.fw-more').first().click();
        await ui.click('.fw-remove');
        await ui.confirm();
        if (await find('#notice-dismiss').isVisible()) await ui.click('#notice-dismiss');
      } else {
        const before = await page.evaluate(() => document.activeElement.outerHTML);
        if (order === 'new-first') await release(0);
        assert.deepEqual(await find('.fw-import strong').allTextContents(),['Вторая']);
        assert.equal(await page.evaluate(() => document.activeElement.outerHTML), before);
        await press('Escape');
      }
    }
    await unchanged();
    assert.deepEqual(await ui.names(),['Исходная']);
    assert.ok(await open.isEnabled());
    if (stage === 'picker') assert.equal(await page.evaluate(() => window.choices[0].getFile), 0);
    if (stage !== 'bytes') assert.equal(await page.evaluate(() => window.choices[0].read), 0);
  }
  console.log('Запоздалый ответ или отказ при выборе и чтении файла не влияет на повторный импорт OK');
}

export async function browserPicker(ui) {
  const {page, find, press} = ui;
  await ui.library();
  const open = find('.fw-transfer button').first();
  const picker = async () => {
    const waiting = page.waitForEvent('filechooser');
    await open.click();
    return waiting;
  };
  const cancel = await picker();
  await cancel.element().dispatchEvent('cancel');
  assert.ok(await open.isEnabled());
  assert.ok(await open.evaluate(el => el === document.activeElement));
  const old = await picker();
  await ui.edit();
  await ui.library();
  const current = await picker();
  await old.element().evaluate(input => input.dispatchEvent(new Event('change')));
  assert.ok(await open.isDisabled());
  const text = await encodeLibrary([{name:'Свежая', source:'v', format:'latex', variant:null, color:null}]);
  await current.setFiles({name:'new.json', mimeType:'application/json', buffer:Buffer.from(text)});
  await find('.fw-dialog[open]').waitFor();
  assert.deepEqual(await find('.fw-import strong').allTextContents(),['Свежая']);
  await press('Escape');
  assert.ok(await open.isEnabled());
  assert.deepEqual(await ui.names(),[]);
  console.log('Отмена и повторный выбор в браузере OK');
}
