// Public examples in a new offline profile. No real documents or clipboard.
import assert from 'node:assert/strict';
import {mkdir, writeFile, readFile} from 'node:fs/promises';
import {installHost} from '../library/word.mjs';
import {freshProfile,run} from '../library/driver.mjs';

async function shot(ui,name,selector) {
  const box=ui.find(selector).first();
  await box.waitFor();
  await ui.page.mouse.move(1,1);
  await ui.page.evaluate(async()=>{
    await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  const image=await box.screenshot({animations:'disabled',caret:'hide'});
  await mkdir('test-results',{recursive:true});
  await writeFile('test-results/'+name+'.png',image);
  console.log('Help example',name,image.length);
  if(process.argv.includes('--emit-examples')) {
    const data=image.toString('base64');
    for(let i=0;i<data.length;i+=2048) console.log('FW'+name.toUpperCase(),i,data.slice(i,i+2048));
  }
}

await freshProfile(profile=>run(profile,async ui=>{
  const {page,find,click,press}=ui;
  await page.setViewportSize({width:980,height:780});
  await page.getByRole('button',{name:'Дробь',exact:true}).click();
  await page.getByRole('button',{name:'Корень',exact:true}).click();
  await page.keyboard.type('x+1');
  await press('Tab');
  await page.keyboard.type('y-2');
  const formula='\\frac{\\sqrt{x+1}}{y-2}';
  assert.equal(await ui.source(),formula);
  await shot(ui,'input','#editorPanel .paper');
  await press('Shift+ArrowLeft','5');
  assert.equal(await ui.source(),formula.replace('2','5'));
  await press('Control+z');
  assert.equal(await ui.source(),formula);
  // Undo restored the old selection around 2. Choose the entire expression.
  await press('Alt+1','Control+a');
  await find('#target').selectOption('docs');
  await click('#copy');
  assert.deepEqual(await page.evaluate(()=>navigator.clipboard.writes),['\\('+formula+'\\)']);
  await shot(ui,'docs','#editorPanel .titlebar');
  await find('#target').selectOption('word');
  await click('.ff-trigger');
  await find('.ff-dialog .ff-picker select').selectOption('latex');
  await shot(ui,'tex','.ff-dialog');
  const download=page.waitForEvent('download');
  await click('.ff-footer .primary');
  assert.equal(await readFile(await (await download).path(),'utf8'),formula);
  await ui.save('Дробь с корнем');
  await ui.library();
  assert.deepEqual(await ui.names(),['Дробь с корнем']);
  await shot(ui,'library','#library .fw-item');
  await ui.edit();
  await click('[aria-controls="docx"]');
  await click('#dw-demo');
  await find('#dw-count').filter({hasText:'Найдено 4 из 6 формул'}).waitFor();
  await click('#dw-all');
  await find('#dw-apply:enabled').waitFor();
  await shot(ui,'group','#dw-apply');
  await click('#dw-apply');
  await find('#dw-undo:enabled').waitFor();
  await click('#dw-undo');
  await find('#dw-redo:enabled').waitFor();
  console.log('Guide fraction, edit, undo, Docs, TeX, library and group undo OK');
}));

await freshProfile(profile=>run(profile,async ui=>{
  const {page,find}=ui;
  await page.setViewportSize({width:1060,height:840});
  await ui.set('x+1');
  await find('#word-insert:enabled').waitFor();
  await shot(ui,'word','#editorPanel .titlebar');
  await ui.click('#word-insert');
  await ui.message(/Уравнение вставлено/);
  assert.equal(await page.evaluate(()=>window.chrome.webview.calls.at(-1).action),'insert');
  console.log('Guide Word insertion via simulated channel OK');
},{virtual:true,init:installHost}));
