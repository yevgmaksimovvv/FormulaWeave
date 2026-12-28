import assert from 'node:assert/strict';
import { parseFormula } from '../../src/core/index.js';

const tree=(text,format='latex')=>parseFormula(text,format).tree;

export async function reorder(browser,browserPage) {
  for(const mouse of [false,true]) {
    const {page,id,fill,press,click,value,source,setTarget,writes,paste,shot,finish}=
      await browserPage(browser,1280,950,1,false,null,mouse?'move-mouse':'move-keys');
    const pick=(path,n)=>id('reorder').locator('[data-from="'+path+'"][data-term="'+n+'"]');
    const apply=id('applyReorder');
    async function enter(node) {
      await node.waitFor();
      for(let i=0;i<80;i++) {
        if(await node.evaluate(el=>el===document.activeElement)) return press('Enter');
        await press('Tab');
      }
      assert.fail('Недоступно по Tab '+node);
    }
    const preview=async text=>assert.deepEqual(tree(await id('reorderPreview').evaluate(el=>el.value??el.textContent)),tree(text));
    const check=async text=>assert.deepEqual(tree(await value(),'mathlive'),tree(text));
    if(!mouse) {
      await fill('a+b');
      await press('Alt+8');
      await enter(pick('',''));
      await enter(id('wrapFence'));
      await preview('(a+b)');
      await press('Escape');
      assert.equal(await source(),'a+b');
      await press('Alt+1','Control+z');
      assert.equal(await source(),'');
      await press('Control+y','Alt+8');
      await enter(pick('',''));
      await enter(id('wrapFraction'));
      await preview('\\frac{a+b}{1}');
      assert.equal(await source(),'a+b');
      await enter(apply);
      await check('\\frac{a+b}{1}');
      await press('Alt+1','Control+z');
      assert.equal(await source(),'a+b');
    }

    const before='\\frac{a+b_i^2}{\\frac{c}{d}+e}', after='\\frac{a}{\\frac{c}{d}+b_i^2+e}';
    await fill(before);
    const from=pick('numerator',1), to=id('reorder').locator('[data-to="denominator"][data-at="1"]');
    if(mouse) {
      await click('structure');
      await click('openReorder');
      await id('reorder').evaluate(host=>{
        window.moves=[];
        for (const type of ['dragstart','dragenter','dragover','drop','dragend']) {
          host.addEventListener(type,event=>{
            const {from,to,term,at}=event.target.dataset;
            window.moves.push([type,from,to,term,at]);
          });
        }
      });
      await from.dragTo(pick('numerator',0));
      assert.equal(await from.getAttribute('aria-pressed'),'false');
      assert.ok(await apply.isDisabled());
      // Wait until Chromium leaves the cancelled drag and both endpoints
      // are visible before starting a new gesture.
      await page.waitForFunction(()=>window.moves.at(-1)?.[0]==='dragend');
      await id('reorderGroups').evaluate(group=>{
        const src=group.querySelector('[data-from="numerator"][data-term="1"]').getBoundingClientRect();
        const dst=group.querySelector('[data-to="denominator"][data-at="1"]').getBoundingClientRect();
        const frame=group.getBoundingClientRect();
        group.scrollTop+=(src.top+dst.bottom-frame.top-frame.bottom)/2;
      });
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      async function centre(node) {
        return node.evaluate(el=>{
          const rect=el.getBoundingClientRect();
          const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
          return {x,y,visible:document.elementFromPoint(x,y)===el};
        });
      }
      const start=await centre(from),end=await centre(to);
      assert.ok(start.visible && end.visible,JSON.stringify([start,end]));
      await page.mouse.move(start.x,start.y,{steps:5});
      await page.mouse.down();
      await page.mouse.move(start.x+8,start.y,{steps:3});
      await page.mouse.move(end.x,end.y,{steps:15});
      await page.mouse.move(end.x+1,end.y);
      await page.mouse.up();
      assert.ok(await to.evaluate(el=>el.hasAttribute('data-point')),
        await id('reorder').evaluate(el=>JSON.stringify([window.moves.slice(-16),el.querySelector('#reorderMessage').textContent])));
    } else {
      await press('Alt+8');
      await enter(from);
      await enter(to);
    }
    await preview(after);
    assert.equal(await source(),before);
    await shot('preview');
    if(mouse) await apply.click();
    else await enter(apply);
    const copies=[];
    for(const text of [after,before]) {
      if(text===before) {
        await press('Alt+1','Control+z');
        assert.equal(await source(),before);
      }
      await check(text);
      for(const format of ['latex','omml']) {
        await setTarget(format);
        const n=(await writes()).length;
        await click('copyAs');
        const out=(await writes())[n];
        assert.deepEqual(tree(out,format),tree(text));
        copies.push([out,text]);
      }
    }
    await press('Alt+1','Control+y');
    await check(after);
    for(const [out,text] of copies) {
      await click('clear');
      assert.equal(await paste({'text/plain':out}),false);
      await check(text);
    }
    await finish();
  }
}
