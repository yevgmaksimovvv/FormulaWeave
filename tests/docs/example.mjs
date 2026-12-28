// Public, synthetic example only. Capture the exact offline build in a new profile.
import assert from 'node:assert/strict';
import {installHost} from '../library/word.mjs';
import {parseFormula} from '../../src/core/index.js';
import {mkdir, writeFile, readFile} from 'node:fs/promises';
import {freshProfile, run} from '../library/driver.mjs';

await freshProfile(profile => run(profile, async ui => {
  const {page,find,press} = ui;
  await page.setViewportSize({width:1140,height:800});
  assert.equal(await find('#format').inputValue(), 'auto');
  assert.equal(await ui.source(), '');
  await press('Alt+2');
  await page.keyboard.type('sqrt(x+1)/(y-2)');
  assert.equal(await find('#editor').evaluate(el=>el.value), '\\frac{\\sqrt{x+1}}{y-2}');
  await press('ArrowLeft','Backspace','5');
  await page.waitForFunction(()=>document.querySelector('#editor').value === '\\frac{\\sqrt{x+1}}{y-5}');
  assert.equal(await ui.source(),'sqrt(x+1)/(y-5)');
  await find('.fw-recovery summary').filter({hasText:'Сохранено локально'}).waitFor();
  await press('Alt+1');
  await page.mouse.move(1,1);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),1140);
  assert.ok(await find('#copy').isEnabled());
  const png = await page.screenshot({fullPage:true, animations:'disabled', caret:'hide'});
  await mkdir('test-results',{recursive:true});
  await writeFile('test-results/editor.png',png);
  console.log('README example OK, PNG bytes',png.length);
}));

await freshProfile(profile => run(profile, async ui => {
  const {find,click,page} = ui;
  await ui.set('sqrt(x+1)/(y-2)');
  await find('#target').selectOption('docs');
  await click('#copyAs');
  const writes = await page.evaluate(()=>navigator.clipboard.writes);
  assert.deepEqual(writes,['\\(\\frac{\\sqrt{x+1}}{y-2}\\)']);
  await click('#clear');
  await find('#format').selectOption('latex');
  await ui.set('\\frac{x+1}{y-2}');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('5');
  const download = page.waitForEvent('download');
  await click('.ff-trigger');
  await click('.ff-modes button:last-child');
  await find('.ff-dialog .ff-picker select').selectOption('latex');
  await click('.ff-footer .primary');
  const file = await download;
  assert.ok(file.suggestedFilename().endsWith('.tex'));
  assert.equal(await readFile(await file.path(),'utf8'),'\\frac{x+1}{y-5}');
  console.log('README Docs text via mock clipboard and downloaded TeX example OK');
}));

await freshProfile(profile => run(profile, async ui => {
  await ui.set('x+1');
  await ui.click('#word-insert');
  await ui.message(/Уравнение вставлено/);
  const sent = await ui.page.evaluate(()=>window.chrome.webview.calls.at(-1));
  assert.equal(sent.action,'insert');
  assert.deepEqual(parseFormula(sent.omml,'omml').tree,parseFormula('x+1','latex').tree);
  console.log('README x+1 example via model Word channel OK');
}, {virtual:true,init:installHost}));
