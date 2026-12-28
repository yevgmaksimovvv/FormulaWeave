import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { panel } from '../../integrations/docs/build.mjs';

const files = panel();
const template = files['Panel.html']
  .replace('<?= windowId ?>','00000000-0000-4000-8000-000000000001')
  .replace('<?= documentId ?>','doc-tab')
  .replace('<?= target ?>','paragraph')
  .replace('<?!= client ?>', '<!--client-->');
// The compiled XML reader contains processing instructions as literal data.
assert.ok(!template.includes('<?'));
assert.equal(template.split('<!--client-->').length, 2);
const html = template.replace('<!--client-->', () => files['Client.html']);
assert.deepEqual(JSON.parse(files['appsscript.json']).oauthScopes, [
  'https://www.googleapis.com/auth/documents.currentonly',
  'https://www.googleapis.com/auth/script.container.ui',
]);

// Simulate the asynchronous HTML Service host. The server itself is checked
// separately with a synthetic DocumentApp implementation in panel.test.js.
function host() {
  const calls = window.calls = [];
  window.mode = 'ok';
  window.google = { script: {
    host: {
      editor: { focus() { parent.document.querySelector('textarea').focus(); } },
      close() { window.closedPanel = true; },
    },
    run: { withFailureHandler(fail) {
      return { withSuccessHandler(accept) { return { checkContext(request) {
        calls.push(request);
        const reply = { ...request, ok:true };
        if (window.mode === 'deny') return fail(Error('synthetic-private-exception'));
        if (window.mode === 'hold') { window.delayed = () => accept(reply); return; }
        if (window.mode === 'tab') reply.documentId = 'different-tab';
        setTimeout(() => accept(reply), 20);
      } }; } };
    } },
  } };
}

const browser = await chromium.launch({ headless:true });
try {
  const page = await browser.newPage({ offline:true, permissions:[], viewport:{width:720,height:760} });
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => requests.push(r.url()));
  page.setDefaultTimeout(5000);
  await page.setContent('<textarea>Абзац для проверки</textarea><iframe width="300" height="670" title="Панель"></iframe>');
  const text = page.locator('textarea');
  const frame = page.frames()[1];
  await frame.evaluate(host);
  await frame.setContent(html);
  const el = id => frame.locator('#' + id);
  const click = id => el(id).click();
  const open = async () => {
    await click('resume');
    await el('editor').waitFor();
    assert.equal(await frame.evaluate(() => document.activeElement.id), 'source');
  };
  const mode = value => frame.evaluate(value => { window.mode = value; }, value);
  const source = el('source');
  assert.ok(await el('editor').isHidden());
  await mode('deny');
  await click('resume');
  await el('status').filter({ hasText:'Проверьте разрешения' }).waitFor();
  assert.ok(await el('editor').isHidden());
  assert.ok(!(await el('status').innerText()).includes('synthetic'));
  await mode('ok');
  await open();
  await page.keyboard.press('Tab');
  assert.equal(await frame.evaluate(()=>document.activeElement.id), 'fraction');
  await page.keyboard.press('Enter');
  assert.equal(await source.inputValue(), '\\frac{a}{b}');
  assert.deepEqual(await source.evaluate(e=>[e.selectionStart,e.selectionEnd]),[6,7]);
  await page.keyboard.type('x');
  await el('preview').locator('mfrac').waitFor({state:'attached'});
  assert.match(await el('result').innerText(),/\\frac/);
  await source.evaluate(e=>e.setSelectionRange(9,10));
  await click('back');
  assert.ok(await el('editor').isHidden());
  assert.ok(await text.evaluate(t=>t===document.activeElement));
  await mode('tab');
  await click('resume');
  await el('status').filter({ hasText:'Проверьте разрешения' }).waitFor();
  assert.ok(await el('editor').isHidden());
  await mode('ok');
  await open();
  assert.deepEqual(await source.evaluate(e=>[e.selectionStart,e.selectionEnd]),[9,10]);
  await page.keyboard.type('7');
  assert.equal(await source.inputValue(), '\\frac{x}{7}');
  await source.fill('\\alpha');
  await source.selectText();
  await click('fraction');
  assert.equal(await source.inputValue(), '\\frac{\\alpha}{b}');
  assert.equal(await el('preview').locator('mfrac').count(),1);
  assert.match(await el('preview').locator('mfrac').textContent(),/α/);
  assert.equal(await source.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),'b');
  await source.fill('$x$');
  await source.evaluate(e=>e.setSelectionRange(1,2));
  await click('fraction');
  assert.equal(await source.inputValue(), '$\\frac{x}{b}$');
  assert.equal(await el('preview').locator('mfrac').count(),1);
  await source.selectText();
  await click('fraction');
  assert.equal(await source.inputValue(), '$\\frac{x}{b}$');
  assert.match(await el('warning').innerText(),/разделител/);
  for (const xml of ['<math><mi>x</mi>', '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>']) {
    await source.fill(xml);
    await click('fraction');
    assert.equal(await source.inputValue(), xml);
    assert.match(await el('warning').innerText(),/XML/);
  }
  for(const [left,right] of [['\\(','\\)'],['\\[','\\]']]) {
    const input=left+'x'+right;
    await source.fill(input);
    await source.selectText();
    await click('fraction');
    assert.equal(await source.inputValue(),input);
    assert.match(await el('warning').innerText(),/разделител/);
  }
  await source.fill('');
  await page.keyboard.type('x/y');
  await el('preview').locator('mfrac').waitFor({state:'attached'});
  assert.equal(await el('result').innerText(),'\\frac{x}{y}');
  assert.ok(await frame.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
  await text.click();
  await el('editor').waitFor({state:'hidden'});
  await mode('hold');
  await click('resume');
  await text.click();
  await frame.evaluate(()=>window.delayed());
  assert.ok(await el('editor').isHidden());
  await mode('ok');
  await open();
  assert.equal(await source.inputValue(),'x/y');
  await click('resume');
  await open();
  await click('close');
  assert.ok(await frame.evaluate(()=>window.closedPanel));
  assert.equal(await text.inputValue(), 'Абзац для проверки');
  const calls = await frame.evaluate(()=>window.calls);
  assert.ok(calls.length>=6);
  for (const [i,call] of calls.entries()) assert.deepEqual(call, {
    version:1, id:i+1, windowId:'00000000-0000-4000-8000-000000000001', documentId:'doc-tab', target:'paragraph',
  });
  assert.deepEqual(errors,[]);
  assert.deepEqual(requests,[]);
  console.log('Offline Docs sidebar model OK: 300 px, fraction twice, focus, selection, stale response, permission denial, no document edits');
} finally { await browser.close(); }
