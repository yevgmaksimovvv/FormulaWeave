import assert from 'node:assert/strict';

export async function reviewLosses(browser,browserPage,inspectAccessibility) {
  const {id,page,mode,fill,click,press,source,writes,focused,shot,setTarget,finish}=
    await browserPage(browser,1120,810,1,false,null,'loss-review');
  const panel=id('lossReview'), speech=id('editorAlert'), action=id('lossSource');
  const mark=kind=>id('lossItems').locator('li[data-kind="'+kind+'"] mark').first();
  async function cleared() {
    assert.ok(await panel.isHidden());
    assert.equal(await id('lossItems').locator('li').count(),0);
    assert.equal(await speech.textContent(),'');
  }
  await setTarget('docs');
  await id('format').selectOption('latex');
  await fill('\\sum_{j=2}^6 x^3');
  assert.ok(await panel.isVisible());
  assert.equal(await focused(),'source');
  assert.equal(await speech.getAttribute('role'),'alert');
  await speech.filter({hasText:/слагаем/i}).waitFor({state:'attached'});
  assert.match(await action.getAttribute('aria-describedby'),/\blossItems\b/);
  assert.match(await speech.textContent(),/слагаем/i);
  assert.match(await mark('scope').textContent(),/x/);
  await fill('\\sum_{j=2}^6 z^3');
  assert.match(await mark('scope').textContent(),/z/);
  await speech.filter({hasText:/z/}).waitFor({state:'attached'});
  assert.match(await speech.textContent(),/z/);
  assert.doesNotMatch(await speech.textContent(),/x/);
  await setTarget('word');
  await cleared();
  await setTarget('docs');
  const original='\\textcolor[HTML]{A32754}{q}';
  await fill(original);
  await id('format').selectOption('ascii');
  assert.equal(await source(),'q');
  assert.match(await mark('style').textContent(),/q/);
  await action.focus();
  await press('Enter');
  assert.equal(await focused(),'source');
  assert.equal(await source(),original);
  assert.deepEqual(await id('source').evaluate(el=>[el.selectionStart,el.selectionEnd]),[0,original.length]);
  await click('copyAs');
  assert.ok(await id('dialog').isVisible());
  assert.match(await id('copy-warnings').textContent(),/A32754/i);
  await press('Escape');
  assert.equal(await source(),original);
  assert.deepEqual(await writes(),[]);
  await fill('\\sum_{j=2}^6 x^3+\\mathbf{z}');
  await press('Alt+4');
  const spoken=await id('structureDescription').textContent();
  assert.match(spoken,/слагаемое может оказаться вне суммы/i);
  assert.match(spoken,/жирное начертание/i);
  await press('Escape');
  await fill('\\begin{matrix}p&\\\\q&r\\end{matrix}');
  assert.match(await mark('matrix').textContent(),/строка 1.*столбец 2/i);
  await inspectAccessibility(page,mode+'-matrix');
  await shot('matrix');
  await fill('\\frac{\\sqrt{x+1}}{y-2}');
  await cleared();
  await press('Alt+1'); await id('copyAs').click();
  assert.ok(await id('dialog').isHidden());
  assert.deepEqual(await writes(),['\\(\\frac{\\sqrt{x+1}}{y-2}\\)']);
  await finish();
}
