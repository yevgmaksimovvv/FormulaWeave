import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { parseFormula, serializeFormula } from '../../src/core/index.js';

const latex=String.raw`\frac{\sqrt{x+1}}{y-2}`;
const tree=parseFormula(latex).tree;

export async function extensions(browser,browserPage) {
  const {outputFiles}=await build({
    entryPoints:['tests/ui/extension-fixture.js'],write:false,bundle:true,format:'iife',target:'es2022',minify:true,
  });
  const {page,click,id,button,source,value,press,paste,writes,setTarget,shot,finish}
    =await browserPage(browser,1149,801,1,true,outputFiles[0].text);
  const state=async()=>JSON.parse(await id('revision-test').textContent());
  assert.ok(await page.evaluate(()=>window.editor===document.getElementById('editor') && !window.editor.getDraft));
  assert.ok(await id('write-test').isDisabled());
  await click('read-test');
  assert.ok(await id('write-test').isEnabled());
  assert.equal(await source(),latex);
  const imported=await state();
  assert.equal(imported.revision,1);
  assert.equal(imported.context,'selection-1');
  assert.equal(imported.format,'omml');
  assert.deepEqual(imported.tree,tree);
  assert.equal(imported.source,serializeFormula(tree,'omml').text);
  assert.equal(imported.viewFormat,'latex');
  const message=await id('notification').boundingBox(), line=await id('source').boundingBox();
  assert.ok(message.y+message.height<line.y && line.y+line.height<801);
  await shot('word');
  await click('write-test');
  assert.match(await id('notification').innerText(),/совпадает/);
  await button('Документ');
  await click('actual-view');
  await click('state-test');
  assert.equal((await state()).revision,1);
  await button('Редактор');
  assert.equal(await source(),imported.source);
  await button('Документ');
  await click('short-view');
  await button('Редактор');
  assert.equal(await source(),latex);
  await button('Библиотека');
  await click('format-test');
  assert.equal((await state()).tree.variant,'bold');
  await press('Control+z');
  assert.deepEqual((await state()).tree,tree);
  assert.equal((await state()).context,'selection-1');
  assert.equal(await source(),latex);
  await setTarget('docs');
  await click('copyAs');
  assert.deepEqual(await writes(),['\\('+latex+'\\)']);
  assert.match(await id('notification').innerText(),/Проверьте вставку/);
  await click('clear');
  await paste({'application/x-test-formula':'bad','text/plain':'fallback'});
  assert.equal(await value(),'');
  await paste({'application/x-test-formula':'good','text/plain':'fallback'});
  assert.equal(await value(),latex);
  assert.equal((await state()).source,'a+b');
  assert.deepEqual((await state()).tree,tree);
  assert.match(await id('warning').innerText(),/начертание/);
  await setTarget('omml');
  await click('copyAs');
  assert.ok(await id('dialog').isVisible());
  assert.equal(await page.locator('#dialog textarea').inputValue(),imported.source);
  await press('Escape');
  await click('read-test');
  await button('Документ');
  await click('rows-test');
  const initial=await state();
  assert.equal(initial.format,'latex');
  assert.equal(initial.ready,false);
  assert.equal(initial.tree.sub.rows.length,3);
  assert.deepEqual(parseFormula(initial.source,initial.format).tree,initial.tree);
  await click('reload-test');
  assert.deepEqual((await state()).tree,initial.tree);
  assert.equal((await state()).ready,false);
  await button('Редактор');
  assert.equal(await source(),initial.source);
  assert.ok(await id('copy').isDisabled());
  await id('source').fill(initial.source.replace('v','z'));
  const changed=await state();
  assert.equal(changed.tree.sub.rows[0][0].value,'z');
  assert.equal(changed.tree.sub.rows.length,3);
  assert.equal(changed.ready,false);
  assert.match(changed.error,/строку 3/);
  await click('read-test');
  for(const [width,height] of [[320,640],[360,710],[420,840],[750,680],[960,620],[1149,801]]) {
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth),width+' extension controls');
    if(width===360 || width===960) await shot('word-'+width);
  }
  await finish();
}

export async function palette(browser,browserPage) {
  const {page,id,click,press,shot,setTarget,writes,finish}=await browserPage(browser,360,710,1,false,null,'palette');
  const expectedSymbols=Array.from('±×÷⋅≠≈≤≥→⇒∞∈∪∩∅αβγδεθλμπρσφωΔΩ');
  await setTarget('mathml');
  for(const [group,count] of [['templates',10],['symbols',30],['functions',10]]) {
    await click(group);
    const more=id('moreTemplates');
    assert.equal(await more.isVisible(),group==='templates');
    if(group==='templates') {
      const current=()=>page.evaluate(()=>document.activeElement.title);
      assert.equal(await more.getAttribute('aria-expanded'),'false');
      await press('ArrowDown','End');
      assert.equal(await current(),'Индекс');
      await press('ArrowRight');
      assert.equal(await current(),'Дробь');
      await press('Tab');
      assert.ok(await more.evaluate(b=>b===document.activeElement));
      await press('Enter');
      assert.equal(await current(),'Скобки');
      assert.equal(await more.getAttribute('aria-expanded'),'true');
      await press('End');
      assert.equal(await current(),'Матрица');
      await press('Tab','Space','Shift+Tab');
      assert.equal(await current(),'Дробь');
      assert.equal(await page.locator('#palette button').count(),4);
      await click('moreTemplates');
    }
    const tiles=await page.locator('#palette button').all();
    assert.equal(tiles.length,count);
    for(const [i,tile] of tiles.entries()) {
      if(await id('clear').isEnabled()) await click('clear');
      const name=await tile.getAttribute('title');
      await tile.click();
      const slots=group==='symbols'?0:group==='functions'?1:[2,1,2,2,1,1,3,3,3,4][i];
      if(slots) assert.ok(await id('copy').isDisabled(),name+' empty');
      for(let j=0;j<slots;j++) {
        if(j) await press('Tab');
        await press(String(j+1));
      }
      assert.ok(await id('copy').isEnabled(),name+' '+await id('warning').innerText());
      const n=(await writes()).length;
      await click('copyAs');
      if(await id('dialog').isVisible()) await page.locator('#dialog .primary').click();
      const results=await writes();
      assert.equal(results.length,n+1,name);
      const item=parseFormula(results.at(-1),'mathml');
      if(group==='symbols') {
        assert.equal(item.tree.value,expectedSymbols[i],name);
        assert.equal(await tile.getAttribute('aria-label'),name);
      }
    }
    await shot('palette-'+group);
    await setTarget('docs');
    for(const width of [320,330,340,345,346,350,355,356,360,375,390,391,395,400,410,420,430,475,476,480,540,541,550,600,740,741,765,880,881,900,930,950,960,980,1024,1060,1061,1080,1100,1150,1180,1200,1280,1440]) {
      await page.setViewportSize({width,height:710});
      const wrong=await page.evaluate(()=>[...document.querySelectorAll('button:not(dialog *),select,.tile,.canvas,.source-line')].filter(el=>el.offsetWidth &&
        (el.getBoundingClientRect().right>innerWidth+.5 || el.getBoundingClientRect().left<-.5 ||
         el.scrollWidth>el.clientWidth+2)).map(el=>[el.id||el.textContent,el.clientWidth,el.scrollWidth]));
      assert.deepEqual(wrong,[],group+' '+width);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth),group+' '+width);
    }
    await page.setViewportSize({width:360,height:710});
    await setTarget('mathml');
  }
  await finish();
}
