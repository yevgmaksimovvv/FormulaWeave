import assert from 'node:assert/strict';

// Every path starts in a separate offline profile without stored preferences.
export async function firstFraction(browser, browserPage, audit) {
  for (const [width,height,scale,keyboard] of [
    [1366,768,1,false],[1366,768,1,true],[320,640,1,false],[320,640,2,true],
  ]) {
    const {page,id,click,button,press,source,value,focused,shot,finish} =
      await browserPage(browser,width,height,scale,false,null,keyboard?'first-keys':'first-buttons');
    const measure = (target=page) => target.evaluate(() => {
      const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      const box = document.getElementById('editor').getBoundingClientRect();
      return {
        buttons:[...document.querySelectorAll('button')].filter(shown).length,
        templates:[...document.querySelectorAll('#palette button')].filter(shown).length,
        field:[Math.round(box.top), Math.round(box.bottom)],
        inside:box.top >= 0 && box.bottom <= innerHeight && box.width > 0 && box.height > 0,
        overflow:document.documentElement.scrollWidth - innerWidth,
      };
    });
    const first = await measure();
    if (process.env.FORMULAWEAVE_BEFORE) {
      const prior = await browserPage(browser,width,height,scale,false,null,
        keyboard?'previous-keys':'previous-buttons',process.env.FORMULAWEAVE_BEFORE);
      const old = await measure(prior.page);
      assert.equal(await prior.focused(),'editor');
      if (keyboard) await prior.press('Alt+3','Tab','Enter');
      else await prior.button('Дробь');
      await prior.press('x','Tab','2');
      assert.equal(await prior.value(),'\\frac{x}{2}');
      console.log('Previous first fraction',width,height,scale,keyboard?'keyboard':'buttons',JSON.stringify(old));
      await prior.finish();
    }
    assert.equal(first.templates,4);
    assert.ok(first.inside, JSON.stringify(first));
    assert.equal(first.overflow,0);
    assert.equal(await focused(),'editor');
    assert.equal(await page.locator('.stage').evaluate(el=>getComputedStyle(el).outlineWidth),'2px');
    assert.equal(await source(),'');
    assert.equal(await id('format').inputValue(),'auto');
    await shot('first');
    if (keyboard) await press('Alt+3','Tab','Enter');
    else await button('Дробь');
    assert.equal(await focused(),'editor');
    await press('x','Tab','2');
    assert.equal(await value(),'\\frac{x}{2}');
    await press('Backspace','3');
    assert.equal(await source(),'\\frac{x}{3}');
    assert.ok(await id('copy').isEnabled());
    assert.ok(!await id('dialog').isVisible());
    await click('clear');
    assert.equal(await source(),'');
    const cleared = await measure();
    assert.equal(cleared.templates,4);
    assert.ok(cleared.inside);
    if (keyboard) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setPageScaleFactor',{pageScaleFactor:2});
      await page.waitForFunction(()=>window.visualViewport.scale >= 1.99);
    }
    await press('Alt+3','Tab','Tab');
    assert.equal(await focused(),'moreTemplates');
    await press('Enter');
    const expanded = await measure();
    assert.equal(expanded.templates,10);
    assert.ok(first.buttons < expanded.buttons);
    assert.equal(expanded.overflow,0);
    assert.equal(await id('moreTemplates').getAttribute('aria-expanded'),'true');
    assert.equal(await page.evaluate(()=>document.activeElement.title),'Скобки');
    await audit(page,'all-templates-'+width+'-'+scale);
    await press('End');
    assert.equal(await page.evaluate(()=>document.activeElement.title),'Матрица');
    await press('Tab','Enter');
    assert.equal(await id('moreTemplates').getAttribute('aria-expanded'),'false');
    assert.equal((await measure()).templates,4);
    if (keyboard) assert.ok(await page.evaluate(()=>window.visualViewport.scale >= 1.99));
    await press('Alt+2');
    assert.equal(await focused(),'source');
    console.log('First fraction',width,height,scale,keyboard?'keyboard':'buttons',JSON.stringify({first,expanded}));
    await finish();
  }
}
