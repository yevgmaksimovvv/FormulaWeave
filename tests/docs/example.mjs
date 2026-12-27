// Public, synthetic example only. Capture the exact offline build in a new profile.
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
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
  if (process.argv.includes('--emit-example')) {
    const data = png.toString('base64');
    for (let at=0; at<data.length; at+=2048) console.log('FWEXAMPLE',at,data.slice(at,at+2048));
  }
}));
