import assert from 'node:assert/strict';
import { parseFormula } from '../../src/core/index.js';

export async function readings(browser,browserPage,script) {
  for(const panel of [false,true]) {
    const {page,id,paste,fill,click,source,value,shot,finish}=await browserPage(
      browser,panel?360:1140,800,1,panel,panel?script:null,panel?'readings-panel':'readings-file');
    const key='formulaweave.slash-reading', raw=' x/y ', format=id('format');
    const ready=async()=>{
      await id('editor').waitFor();
      if(panel) await page.evaluate(async()=>{
        window.test.webview.select('caret');
        await window.test.word.ready;
      });
    };
    const insert=async()=>assert.equal(await paste({'text/plain':raw}),false);
    async function check(slash,text=raw) {
      assert.ok(await id('readings').isVisible());
      assert.equal(await id('readFraction').getAttribute('aria-pressed'),String(!slash));
      assert.equal(await id('readSlash').getAttribute('aria-pressed'),String(slash));
      assert.deepEqual(parseFormula(await value(),'mathlive').tree,parseFormula(text,slash?'latex':'ascii').tree);
      assert.ok(await id('warning').isHidden());
    }
    await ready();
    const xml='<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>';
    for (let i=0;i<2;i++) {
      assert.equal(await paste({'text/plain':xml}),false);
      assert.equal(await value(),'x');
      await page.keyboard.press('Control+a');
    }
    await insert();
    await check(false);
    assert.ok(await id('readFraction').locator('math mfrac').isVisible());
    assert.match(await id('readSlash').locator('math').textContent(),/x\s*\/\s*y/);
    await shot('choices');
    await format.selectOption('latex');
    await check(false);
    const projected=await source();
    assert.match(projected,/\\frac/);
    assert.equal(await page.evaluate(k=>localStorage.getItem(k),key),null);
    await click('readSlash');
    await check(true);
    assert.equal(await source(),raw);
    assert.equal(await format.inputValue(),'auto');
    await page.keyboard.press('Control+z');
    await check(false);
    assert.equal(await format.inputValue(),'latex');
    assert.equal(await source(),projected);
    await click('redo');
    await check(true);
    await format.selectOption('mathml');
    assert.match(await source(),/<math/);
    await click('restore');
    assert.equal(await source(),raw);
    assert.match(await value(),/\\frac/);
    assert.equal(await format.inputValue(),'ascii');
    await click('clear');
    assert.equal(await format.inputValue(),'ascii');
    assert.equal(await paste({'text/plain':'a/b'}),false);
    assert.equal(await source(),'a/b');
    assert.match(await value(),/\\frac/);
    for(let i=0;i<3;i++) await click('undo');
    await check(true);
    assert.equal(await page.evaluate(k=>localStorage.getItem(k),key),'slash');
    await page.reload();
    await ready();
    await insert();
    await check(true);
    if(panel) {
      await click('word-insert');
      assert.ok(await page.evaluate(()=>{
        const {webview,omml}=window.test, sent=webview.sent.at(-1);
        webview.select('equation',{omml:sent.omml});
        return sent.action==='insert' && sent.omml===omml('x/y');
      }));
    }
    await click('clear');
    await format.selectOption('ascii');
    await insert();
    assert.ok(await id('readings').isHidden());
    assert.match(await value(),/\\frac/);
    await page.addInitScript(k=>{
      for(const name of ['getItem','setItem']) {
        const original=Storage.prototype[name];
        Storage.prototype[name]=function(...args) {
          if(args[0]===k) throw new DOMException('Denied','SecurityError');
          return original.apply(this,args);
        };
      }
    },key);
    await page.reload();
    await ready();
    await fill('x/y');
    await check(false);
    await click('readSlash');
    await fill('a/b');
    await check(true,'a/b');
    await finish();
  }
}
