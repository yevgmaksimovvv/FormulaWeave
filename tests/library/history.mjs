import assert from 'node:assert/strict';
import {demoDocx} from '../../src/docx/index.js';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {freshProfile, run} from './driver.mjs';

const panel = 'details.fw-history', row = '.fw-history-row';
const toggle = '.fw-history-toggle', save = '.fw-history-save';
const clear = '.fw-history-clear', action = '.fw-history-open';
const drafts = '.fw-recovery input[type=checkbox]';
const first = '  x+127  ', second = 'y+238', original = 'q+354', moved = 'p+465';

async function show({find, click}, ready = 'yes') {
  if (!await find(panel).evaluate(el => el.open)) await click(panel + ' summary');
  await find(panel + '[data-ready=' + ready + ']').waitFor();
}

async function count(ui, n) {
  await show(ui);
  await ui.page.waitForFunction(([s,n]) => document.querySelectorAll(s).length === n, [row,n]);
}

function slot({page}) {
  return page.evaluate(async () => {
    const read = request => new Promise((resolve,reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const db = await read(indexedDB.open('formulaweave.library'));
    try { return await read(db.transaction('library').objectStore('library').get('history:1')); }
    finally { db.close(); }
  });
}

async function choose(ui, file, text, again = false) {
  if (!again) {
    await ui.click('.ff-trigger');
    await ui.click('.ff-modes button:first-child');
  }
  const reopen = ui.find(row + '[data-kind=formula] ' + action);
  if (again) assert.equal(await reopen.innerText(), 'Выбрать заново');
  const [picker] = await Promise.all([
    ui.page.waitForEvent('filechooser'), again ? reopen.click() : ui.click('.ff-input button'),
  ]);
  await ui.find('.ff-dialog .ff-modes button:first-child[aria-pressed=true]').waitFor();
  assert.equal(await ui.find('.ff-source textarea').count(), 0);
  await picker.setFiles(file);
  await ui.find('.ff-footer .primary:enabled').waitFor();
  assert.equal(await ui.find('.ff-source textarea').inputValue(), text);
}

async function accept(ui, expected) {
  await ui.click('.ff-footer .primary');
  await ui.find('.ff-dialog').waitFor({state:'hidden'});
  assert.equal(await ui.source(), expected);
}

await freshProfile(async profile => {
  const name = 'example.tex', before = join(profile, name), dir = join(profile, 'relocated');
  const after = join(dir, name);
  await writeFile(before, original, {flag:'wx'});
  await run(profile, async ui => {
    const {find, click} = ui;
    await show(ui);
    assert.match(await find('.fw-recovery + details.fw-history summary').innerText(), /История/);
    assert.equal(await find(toggle).isChecked(), false);
    await find('.fw-recovery[data-ready=yes]').waitFor();
    assert.ok(await find(drafts).isChecked());
    await click('.fw-recovery summary');
    await find(drafts).uncheck();
    await click('.fw-recovery summary');
    await ui.set('z+576');
    await choose(ui, before, original);
    await accept(ui, original);
    await count(ui, 0);
    assert.equal(await slot(ui), undefined);

    await find(toggle).check();
    await find(save + ':enabled').waitFor();
    assert.equal(await find(drafts).isChecked(), false);
    await find('#format').selectOption('latex');
    for (const [i,text] of [first,second].entries()) {
      await ui.set(text);
      await count(ui, i);
      await click(save);
      await count(ui, i + 1);
    }
    await choose(ui, before, original);
    await ui.press('Escape');
    assert.equal(await ui.source(), second);
    await count(ui, 2);
    await choose(ui, before, original);
    await accept(ui, original);
    await count(ui, 3);
    assert.deepEqual(await find(row).evaluateAll(rows => rows.map(el => el.dataset.kind)),
      ['formula','version','version']);
    assert.doesNotMatch(await slot(ui), /q\+354|z\+576|fakepath|library-profile-/);
  });

  await mkdir(dir);
  await rename(before, after);
  await writeFile(after, moved);
  await run(profile, async ui => {
    const {find, click, press} = ui;
    await count(ui, 3);
    assert.equal(await ui.source(), '');
    assert.ok(await find(toggle).isChecked());
    assert.equal(await find(drafts).isChecked(), false);
    const open = i => find(row + '[data-kind=version]').nth(i).locator(action);
    assert.equal(await open(0).innerText(), 'Открыть копию');
    await open(0).click();
    await ui.page.waitForFunction(s => document.querySelector('#source').value === s, second);
    await ui.set('t+687');
    await count(ui, 3);
    await open(1).click();
    assert.equal(await open(1).innerText(), 'Заменить текущий ввод');
    assert.equal(await ui.source(), 't+687');
    await open(1).click();
    await ui.page.waitForFunction(s => document.querySelector('#source').value === s, first);
    assert.equal(await find('#format').inputValue(), 'latex');
    await click('#undo');
    assert.equal(await ui.source(), 't+687');

    await count(ui, 3);
    await find(toggle).uncheck();
    await find(toggle + ':enabled').waitFor();
    const snapshot = await slot(ui);
    await choose(ui, after, moved, true);
    assert.equal(await ui.source(), 't+687');
    await press('Escape');
    assert.equal(await ui.source(), 't+687');
    await count(ui, 3);
    await choose(ui, after, moved, true);
    await accept(ui, moved);
    await count(ui, 3);
    assert.equal(await slot(ui), snapshot);
    await find(row + '[data-kind=version] .fw-history-delete').first().click();
    await count(ui, 2);
    assert.doesNotMatch(await slot(ui), /y\+238/);
    assert.equal(await ui.source(), moved);
  });
  assert.equal(await readFile(after,'utf8'), moved);

  await run(profile, async ui => {
    await count(ui, 2);
    assert.equal(await ui.find(toggle).isChecked(), false);
    await ui.find(row + '[data-kind=version] ' + action).click();
    await ui.page.waitForFunction(s => document.querySelector('#source').value === s, first);
    await count(ui, 2);
    await ui.click(clear);
    assert.equal(await ui.find(row).count(), 2);
    await ui.click(clear);
    await count(ui, 0);
    assert.equal(await ui.source(), first);
  });
  await run(profile, async ui => {
    await count(ui, 0);
    assert.doesNotMatch((await slot(ui)) ?? '', /example\.tex|x\+127|y\+238/);
  });
});
console.log('Две версии, перенос .tex, отмена, отключение и очистка после перезапуска OK');

await freshProfile(profile => run(profile, async ui => {
  await show(ui);
  await ui.find(toggle).check();
  await ui.find(toggle + ':enabled').waitFor();
  await ui.find('#format').selectOption('latex');
  for (let i = 0; i < 10; i++) {
    await ui.set('x+' + (820 + i));
    await ui.click(save);
    await count(ui, i + 1);
  }
  await choose(ui, {name:'limit.tex', mimeType:'text/plain', buffer:Buffer.from(original)}, original);
  await accept(ui, original);
  await show(ui);
  await ui.find(row + '[data-kind=formula]').waitFor();
  assert.equal(await ui.find(row).count(), 10);
  assert.equal(await ui.find(row).first().getAttribute('data-kind'), 'formula');
  assert.doesNotMatch(await slot(ui), /x\+820|q\+354/);
  assert.match(await slot(ui), /x\+821/);
}));

await freshProfile(async profile => {
  await run(profile, async ui => {
    await show(ui, 'no');
    assert.equal(await ui.find(toggle).isChecked(), false);
    await ui.find(panel + ' [role=status]').filter({hasText:/недоступ|не удалось/i}).waitFor();
    await ui.set('z+798');
    assert.ok(await ui.find(save).isDisabled());
    assert.equal(await ui.source(), 'z+798');
    assert.doesNotMatch(await ui.page.evaluate(() => JSON.stringify(localStorage)), /z\+798/);
  }, {init:() => {
    IDBFactory.prototype.open = () => { throw new DOMException('Denied', 'SecurityError'); };
  }});
  await run(profile, async ui => {
    await count(ui, 0);
    assert.equal(await slot(ui), undefined);
  });
});
console.log('Общий предел истории и отказ IndexedDB OK');

await freshProfile(async profile => {
  await run(profile, async ui => {
    await show(ui);
    await ui.find(toggle).check();
    await ui.find(save + ':enabled').waitFor();
    await ui.click('[aria-controls="docx"]');
    await ui.find('#dw-file').setInputFiles({
      name:'chapter.docx', mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer:Buffer.from(demoDocx()),
    });
    await ui.find('#dw-name').filter({hasText:'chapter.docx'}).waitFor();
    await ui.edit();
    await count(ui,1);
    const entries = JSON.parse(await slot(ui)).items;
    assert.deepEqual(Object.keys(entries[0]).sort(),['kind','name','time']);
    assert.equal(entries[0].kind,'docx');
    assert.equal(entries[0].name,'chapter.docx');
  });
  await run(profile, async ui => {
    await ui.set('z+22');
    await count(ui,1);
    const [picker] = await Promise.all([
      ui.page.waitForEvent('filechooser'),ui.click(row + '[data-kind=docx] ' + action),
    ]);
    await picker.setFiles([]);
    assert.ok(await ui.find('#dw-document').isHidden());
    await ui.edit();
    assert.equal(await ui.source(),'z+22');
  });
});
console.log('Recent DOCX needs a new picker and grants no document access OK');
