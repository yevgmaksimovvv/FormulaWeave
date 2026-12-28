import assert from 'node:assert/strict';
import { DOCS_MIME } from '../../src/clipboard/index.js';

const sum='\\sum_{k=1}^{n}k^2+1';
const nested='\\frac{\\int_a^b\\cos x\\,dx}{\\sum_1^n k+\\prod_1^n i}';

function paint(page) {
  return page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
}

// A visible element can still be below the viewport or cropped by its own frame.
async function visible(node) {
  const box=await node.evaluate(el=>{
    const rect=el.getBoundingClientRect();
    return {start:Math.floor(rect.top),end:Math.ceil(rect.bottom),height:innerHeight,
      clipped:el.clientHeight+1<el.scrollHeight,wide:document.documentElement.scrollWidth>innerWidth};
  });
  assert.ok(box.start>=0 && box.end<=box.height && box.end>box.start && !box.wide,JSON.stringify(box));
  return box;
}

async function immediate(ui) {
  const {page,id,press,fill,shot,focused,writes,setTarget,source,paste}=ui;
  for (const [label,text] of [['sum',sum],['nested',nested]]) {
    await fill(text);
    await press('Alt+1');
    await paint(page);
    const count=(await writes()).length;
    await id('copyAs').click();
    await paint(page);
    const toast=id('notification');
    assert.equal(await focused(),'editor');
    assert.ok(await id('dialog').isHidden());
    assert.match(await toast.innerText(),/сверьте границы.*суммы/);
    if(text===nested) assert.match(await toast.innerText(),/произведения.*подынтегрального.*аргумента функции/);
    assert.equal((await visible(toast)).clipped,false);
    const bounds=await toast.boundingBox(), field=await id('editor').boundingBox();
    assert.ok(bounds.y>=field.y+field.height);
    assert.equal((await writes()).length,count+1);
    await shot(label,false);
    await press('End','NumpadAdd','7');
    assert.ok((await source()).endsWith('+7'));
    assert.ok(await toast.isHidden());
  }
  await setTarget('word');
  await id('clear').click();
  const data=JSON.stringify({data:JSON.stringify({resolved:{
    dsl_spacers:'\x1a\x1f-a\x1e',dsl_styleslices:[{stsl_type:'equation_function',stsl_styles:[null,{eqfs_c:'\\sin'}]}],
  }})});
  await paste({[DOCS_MIME]:data});
  await paint(page);
  assert.match(await id('warning').innerText(),/аргумента функции/);
  const count=(await writes()).length;
  await id('copyAs').click();
  assert.equal((await writes()).length,count+1);
  assert.ok(await id('dialog').isHidden());
  await setTarget('docs');
  await fill(sum);
  await page.evaluate(()=>{navigator.clipboard.deny=true;});
  await press('Alt+1'); await id('copyAs').click();
  const dialog=id('dialog');
  await dialog.waitFor();
  await paint(page);
  assert.match(await id('copy-warnings').innerText(),/суммы/);
  await visible(id('copy-warnings').locator('li').first());
  assert.equal(await dialog.evaluate(el=>el.scrollTop),0);
  assert.ok(await dialog.locator('textarea').evaluate(t=>document.activeElement===t &&
    t.selectionStart===0 && t.selectionEnd===t.value.length));
  await shot('manual',false);
  await press('Escape');
  assert.equal(await focused(),'editor');
  assert.equal((await writes()).length,count+1);
}

async function review(ui,text,first,inspect) {
  const {page,id,press,fill,shot,focused,writes,mode}=ui;
  const count=(await writes()).length;
  await fill(text);
  await press('Alt+1'); await id('copyAs').click();
  const dialog=id('dialog'), checks=id('copy-warnings'), confirm=dialog.locator('.primary');
  await dialog.waitFor();
  await paint(page);
  assert.equal((await writes()).length,count);
  assert.equal(await dialog.evaluate(el=>el.scrollTop),0);
  assert.equal(await checks.evaluate(el=>el.scrollTop),0);
  assert.equal(await confirm.getAttribute('aria-describedby'),'copy-warnings');
  assert.match(await checks.locator('li').first().innerText(),first);
  assert.match(await checks.innerText(),/суммы/);
  const box=await visible(checks);
  assert.ok(box.end-box.start>=38);
  if (!box.clipped) await visible(checks.locator('li').first());
  await shot('review',false);
  if(inspect) await inspect(page,mode+'-copy-review');
  if(box.clipped) {
    assert.equal(await focused(),'copy-warnings');
    await visible(id('copy-more'));
    assert.ok(await confirm.isDisabled());
    await press('End');
    await page.waitForFunction(()=>!document.querySelector('#dialogBody .primary').disabled);
    await press('Tab','Tab');
  }
  assert.ok(await confirm.evaluate(b=>document.activeElement===b));
  await visible(confirm);
  await press('Enter');
  await dialog.waitFor({state:'hidden'});
  assert.equal((await writes()).length,count+1);
  assert.equal(await focused(),'editor');
}

async function late(ui) {
  const {id,page,press,fill,focused,setTarget}=ui;
  await page.evaluate(()=>{
    navigator.clipboard.writeText=()=>new Promise((resolve,reject)=>{window.resolveCopy=resolve;window.rejectCopy=reject;});
  });
  await fill(sum);
  for(const leave of ['target','panel']) for (const outcome of ['resolveCopy','rejectCopy']) {
    await setTarget('docs');
    await press('Alt+1'); await id('copyAs').click();
    if(leave==='target') await setTarget('word');
    else await page.locator('#navigation [aria-controls="library"]').click();
    const previous=await focused();
    await page.evaluate(name=>window[name](),outcome);
    await paint(page);
    assert.ok(await id('dialog').isHidden());
    assert.ok(await id('notification').isHidden());
    assert.equal(await focused(),previous);
    if(leave==='panel') await page.locator('#navigation [aria-controls="editorPanel"]').click();
  }
}

export async function copyAdvice(browser,browserPage,inspect) {
  for (const [width,height,stage,virtual] of [
    [320,640,'copy',false], [360,710,'copy',true],
    [320,480,'style',false], [640,360,'zoom',true], [180,320,'style',true],
  ]) {
    const ui=await browserPage(browser,width,height,stage==='zoom'?2:1,virtual,null,'docs-'+stage);
    await ui.id('format').selectOption('latex');
    await ui.setTarget('docs');
    if(stage==='copy') {
      await immediate(ui);
      await late(ui);
    } else if(stage==='style') {
      await review(ui,'\\mathbf{'+nested+'}',/жирное/,inspect);
    } else {
      await ui.id('zoomIn').focus();
      await ui.press('Enter','Enter','Enter','Enter');
      await review(ui,'\\sum_{\\substack{i=1\\\\j=2}}^n y',/остаться текстом/,inspect);
    }
    await ui.finish();
  }
}
