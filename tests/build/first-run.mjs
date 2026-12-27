import assert from 'node:assert/strict';

// Only the compiled local entry point is used, including the target of the shortcut.
export async function firstRun(page, label) {
  const guide = page.locator('#word-guide');
  const dialog = page.locator('#dialog');
  const focus = () => page.evaluate(() => document.activeElement.id);
  for (const [width,height] of [[360,640],[1366,768]]) {
    await page.setViewportSize({width,height});
    await page.reload();
    await page.locator('#editor').waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await focus(),'editor');
    assert.equal(await page.locator('#source').inputValue(),'');
    assert.ok(await guide.isVisible());
    assert.equal(await dialog.isVisible(),false);
    const geometry = await page.evaluate(() => {
      const shown = selector => {
        const {top,bottom,left,right,width,height} = document.querySelector(selector).getBoundingClientRect();
        return top >= 0 && bottom <= innerHeight && left >= 0 && right <= innerWidth && width > 0 && height > 0;
      };
      return {
        focused:shown('#editor'), entry:shown('#word-guide'), fraction:shown('[title="Дробь"]'),
        overflow:document.documentElement.scrollWidth - innerWidth,
      };
    });
    assert.deepEqual(geometry,{focused:true,entry:true,fraction:true,overflow:0});
    assert.doesNotMatch(await page.locator('body').innerText(),/SHA-?256|npm ci/iu);
    await page.keyboard.type('x+1');
    assert.equal(await page.locator('#source').inputValue(),'x+1');
    for (let i=0; i<48 && await focus() !== 'word-guide'; i++) {
      await page.keyboard.press('Tab');
    }
    assert.equal(await focus(),'word-guide','Help is reachable with Tab');
    await page.keyboard.press('Enter');
    await page.locator('#dialog[open]').waitFor();
    const text = await dialog.innerText();
    assert.match(text,/Windows 11 x64/);
    assert.match(text,/Word x64/);
    assert.match(text,/Открыть редактор/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    assert.equal(await focus(),'word-guide');
    assert.equal(await page.locator('#source').inputValue(),'x+1');
    await page.keyboard.press('Alt+1');
    assert.equal(await focus(),'editor');
    console.log('Offline first input and Word help OK',label,width,height);
  }
}
