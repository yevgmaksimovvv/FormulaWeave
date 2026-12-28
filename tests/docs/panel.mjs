import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { DOCS_MIME } from '../../src/clipboard/index.js';
import { fraction } from '../clipboard/samples.js';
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
  window.transfers = [];
  window.locationKey = 'A'.repeat(43);
  window.kind = 'cursor';
  window.google = { script: {
    host: {
      editor: { focus() { parent.document.querySelector('textarea').focus(); } },
      close() { window.closedPanel = true; },
    },
    run: { withFailureHandler(fail) {
      return { withSuccessHandler(accept) { return { checkTransfer(request) {
        window.transfers.push(request);
        const reply={...request,ok:true,position:window.locationKey,kind:window.kind};
        if(window.mode==='deny') return fail(Error('synthetic-private-exception'));
        if(window.mode==='hold') {window.delayed=()=>accept(reply);return;}
        setTimeout(()=>accept(reply),10);
      }, checkContext(request) {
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
  // Move exactly what a reader sees to a new offline profile. No system
  // clipboard, network or shared storage is involved in this transfer.
  await frame.locator('#transfer summary').click();
  const marker='FormulaWeave (исходник для правки) ⟦';
  const matrix='  \\begin{matrix}p&\\\\q&r\\end{matrix}  ';
  const sum='\\sum_{k=1}^{n}k^2';
  for(const sample of [matrix,sum]) {
    await source.fill(sample);
    const record=await el('portable').inputValue();
    assert.equal(record,marker+sample+'⟧');
    const copy=await browser.newContext({offline:true,serviceWorkers:'block',permissions:[]});
    try {
      const other=await copy.newPage();
      other.setDefaultTimeout(5000);
      other.on('pageerror',e=>errors.push(e.message));
      other.on('request',r=>requests.push(r.url()));
      const stored=record.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
      await other.goto('data:text/html;charset=utf-8,'+encodeURIComponent(
        '<!doctype html><meta charset="utf-8"><pre id="reader" style="white-space:pre-wrap">'+stored+'</pre>'));
      await other.reload();
      const visible=await other.locator('#reader').evaluate(el=>{
        const selection=getSelection();
        selection.selectAllChildren(el);
        const data=new DataTransfer();
        data.setData('text/plain',selection.toString());
        return data.getData('text/plain');
      });
      assert.equal(visible,record);
      await other.evaluate(host);
      await other.setContent(html.replace('doc-tab','copied-tab'));
      const id=name=>other.locator('#'+name);
      await id('resume').click();
      await id('editor').waitFor();
      assert.equal(await id('source').inputValue(),'');
      await id('source').fill('x+1');
      await other.locator('#transfer summary').click();
      for(const invalid of [sample,visible.slice(0,-1),visible+visible,marker+'\\frac{x}{}⟧',marker+'x'.repeat(4097)+'⟧']) {
        await id('incoming').fill(invalid);
        await id('inspect').click();
        assert.ok(await id('apply').isDisabled());
        assert.equal(await id('source').inputValue(),'x+1');
      }
      await id('incoming').fill(visible);
      await id('inspect').click();
      assert.equal(await id('extracted').inputValue(),sample);
      assert.match(await id('transferStatus').innerText(),/могли изменить вручную/);
      await id('cancel').click();
      assert.equal(await id('source').inputValue(),'x+1');
      await id('inspect').click();
      await id('resume').click();
      await other.evaluate(()=>window.mode='deny');
      await id('resume').click();
      assert.ok(await id('editor').isHidden());
      await other.evaluate(()=>window.mode='ok');
      await id('resume').click();
      await id('editor').waitFor();
      assert.ok(await id('apply').isDisabled());
      await id('inspect').click();
      await id('source').fill('x+2');
      assert.ok(await id('apply').isDisabled());
      await id('inspect').click();
      await id('apply').click();
      assert.equal(await id('source').inputValue(),sample);
      assert.equal(await id('portable').inputValue(),visible);
      const next=sample===matrix ? sample.replace('q','z') : sample.replace('^2','^3');
      await id('incoming').fill(marker+next+'⟧');
      await id('inspect').click();
      assert.equal(await id('extracted').inputValue(),next);
      assert.equal(await id('source').inputValue(),sample);
      await id('apply').click();
      assert.equal(await id('source').inputValue(),next);
      assert.equal(await id('portable').inputValue(),marker+next+'⟧');
      const calls=await other.evaluate(()=>window.calls);
      assert.equal(calls.length,3);
      for(const [i,call] of calls.entries()) assert.deepEqual(call,{
        version:1,id:i+1,windowId:'00000000-0000-4000-8000-000000000001',documentId:'copied-tab',target:'paragraph',
      });
    } finally { await copy.close(); }
    if(await el('editor').isHidden()) await open();
    assert.equal(await source.inputValue(),sample);
  }
  // Two independent visible copies. The simulated viewer has no extension
  // and a read-only surface. The author keeps their draft when choosing cancel.
  const ownerDraft=await source.inputValue();
  const shared=await el('portable').inputValue();
  const second=await browser.newPage({offline:true,permissions:[],serviceWorkers:'block'});
  second.setDefaultTimeout(5000);
  second.on('request',req=>requests.push(req.url()));
  second.on('pageerror',err=>errors.push(err.message));
  await second.evaluate(host);
  await second.setContent(html.replace('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002'));
  await second.locator('#resume').click();
  await second.locator('#source').fill(ownerDraft);
  await second.locator('#transfer summary').click();
  assert.equal(await second.locator('#portable').inputValue(),shared);
  const revised=ownerDraft.replace('^2','^4');
  await second.locator('#source').fill(revised);
  const otherEdit=await second.locator('#portable').inputValue();
  if(await el('editor').isHidden()) await open();
  assert.notEqual(shared,otherEdit);
  await el('incoming').fill(otherEdit);
  await click('inspect');
  assert.equal(await el('extracted').inputValue(),ownerDraft.replace('^2','^4'));
  assert.ok(await el('apply').isEnabled());
  await click('cancel');
  assert.ok(await el('apply').isDisabled());
  assert.equal(await el('extracted').inputValue(),'');
  assert.equal(await el('incoming').inputValue(),otherEdit);
  assert.match(await el('transferStatus').innerText(),/не изменился/);
  assert.equal(await source.inputValue(),ownerDraft);
  assert.equal(await el('portable').inputValue(),shared);
  assert.equal(await second.locator('#portable').inputValue(),otherEdit);
  assert.equal(await second.locator('#source').inputValue(),revised);
  await second.close();
  const viewer=await browser.newPage({offline:true,permissions:[],serviceWorkers:'block'});
  try {
    await viewer.setContent('<textarea></textarea>');
    await viewer.locator('textarea').evaluate((node,value)=>node.value=value,otherEdit);
    const contents=viewer.locator('textarea');
    assert.ok(await contents.isEditable());
    await contents.evaluate(node=>{node.readOnly=true;});
    assert.equal(await contents.isEditable(),false);
    await contents.focus();
    await viewer.keyboard.type('x');
    assert.equal(await contents.inputValue(),otherEdit);
    assert.equal(await viewer.locator('#editor').count(),0);
  } finally {await viewer.close();}
  if(await el('editor').isHidden()) await open();
  console.log('Coauthor source change, decline and read-only viewer without panel OK');
  console.log('Visible source across isolated profiles OK: padded matrix, sum, refused edits and manual changes');
  assert.equal(await text.inputValue(), 'Абзац для проверки');
  const calls = await frame.evaluate(()=>window.calls);
  assert.ok(calls.length>=6);
  for (const [i,call] of calls.entries()) assert.deepEqual(call, {
    version:1, id:i+1, windowId:'00000000-0000-4000-8000-000000000001', documentId:'doc-tab', target:'paragraph',
  });
  await frame.locator('#native summary').click();
  await source.fill('x/7');
  const locate=async()=>{
    await click('locate');
    await frame.waitForFunction(()=>!document.getElementById('prepare').disabled);
  };
  const prepare=async()=>{
    await click('prepare');
    await frame.waitForFunction(()=>!document.getElementById('locate').disabled);
  };
  const selected=()=>el('outgoing').evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd));
  await locate();
  assert.equal(await el('outgoing').inputValue(),'');
  assert.ok(await el('pasteHelp').isHidden());
  assert.doesNotMatch(await el('native').innerText(),/Ctrl\+V/);
  await prepare();
  assert.equal((await el('native').innerText()).match(/Ctrl\+V/g)?.length,1);
  assert.doesNotMatch(await el('nativeStatus').innerText(),/Ctrl\+V/);
  assert.equal(await selected(),'\\(\\frac{x}{7}\\)');
  const copied=await selected();
  // Only the simulated user's paste can change this receiver.
  const buffer=['Лево ','Уравнение',' и ','Уравнение',' право'];
  const original=[...buffer];
  const targets=new Map([['A'.repeat(43),1],['B'.repeat(43),3]]);
  const undo=[];
  async function gesture() {
    const position=await frame.evaluate(()=>window.transfers.at(-1).position);
    const index=targets.get(position);
    const value=await selected();
    assert.ok(index && value);
    undo.push(buffer.slice());
    buffer.splice(index,1,value);
  }
  const line=await page.evaluate(text=>{
    const prose=document.createElement('textarea');
    prose.value='До  после';
    prose.setRangeText(text,3,3,'end');
    return prose.value;
  },copied);
  assert.equal(line,'До '+copied+' после');
  assert.equal(await text.inputValue(),'Абзац для проверки');

  await frame.evaluate(()=>window.kind='equation');
  await locate();
  const beforeConflict=await el('portable').inputValue();
  const versionA=await source.inputValue();
  await frame.evaluate(()=>window.locationKey='B'.repeat(43));
  await prepare();
  assert.equal(await el('outgoing').inputValue(),'');
  assert.match(await el('nativeStatus').innerText(),/заново/);
  assert.ok(await el('pasteHelp').isHidden());
  assert.deepEqual(buffer,original);
  assert.equal(await source.inputValue(),versionA);
  assert.equal(await el('portable').inputValue(),beforeConflict);
  assert.ok(beforeConflict.includes(versionA));
  await locate();
  await prepare();
  await gesture();
  assert.deepEqual(buffer,['Лево ','Уравнение',' и ',copied,' право']);
  const reopened=JSON.parse(JSON.stringify(buffer));
  assert.equal(reopened[3],copied);
  const edited=reopened[3].replace('{7}','{8}');
  const shape=JSON.parse(JSON.parse(fraction).data);
  const parts=/^\\\(\\frac\{([a-z])\}\{([0-9])\}\\\)$/.exec(edited);
  assert.ok(parts);
  shape.resolved.dsl_spacers='\u001a\u0019'+parts[1]+'\u001d'+parts[2]+'\u001b\u001e';
  const returned=JSON.stringify({data:JSON.stringify(shape)});
  buffer.splice(0,buffer.length,...undo.pop());
  assert.deepEqual(buffer,original);
  await locate();
  await source.fill('x/8');
  assert.ok(await el('prepare').isDisabled());
  await mode('hold');
  await click('locate');
  await source.fill('x/9');
  await frame.evaluate(()=>window.delayed());
  assert.ok(await el('prepare').isDisabled());
  await mode('deny');
  await click('locate');
  assert.equal(await el('outgoing').inputValue(),'');
  assert.equal(await source.inputValue(),'x/9');
  await mode('ok');
  const paste=async(type,data)=>el('pasteEquation').evaluate((target,[type,data])=>{
    const clipboardData=new DataTransfer();
    clipboardData.setData(type,data);
    return target.dispatchEvent(new ClipboardEvent('paste',{cancelable:true,bubbles:true,clipboardData}));
  },[type,data]);
  for(const [type,data] of [['text/plain','same text'],[DOCS_MIME,'bad'],['text/html','<img>']]) {
    assert.equal(await paste(type,data),false);
    assert.ok(await el('acceptEquation').isDisabled());
    assert.equal(await source.inputValue(),'x/9');
  }
  assert.equal(await paste(DOCS_MIME,fraction),false);
  assert.equal(await el('equationReview').inputValue(),'\\(\\frac{m}{4}\\)');
  await click('keepDraft');
  assert.equal(await source.inputValue(),'x/9');
  await paste(DOCS_MIME,returned);
  await click('acceptEquation');
  assert.equal(await source.inputValue(),edited);
  assert.equal(await el('preview').locator('mfrac').count(),1);
  assert.equal(await text.inputValue(),'Абзац для проверки');
  const transfers=await frame.evaluate(()=>window.transfers);
  assert.equal(transfers.length,9);
  for(const call of transfers) assert.deepEqual(Object.keys(call).sort(),
    ['documentId','id','position','target','version','windowId']);
  await click('close');
  assert.ok(await frame.evaluate(()=>window.closedPanel));
  console.log('Synthetic Docs transfer OK: cursor, second equation, denied or changed position, explicit paste and readback');
  assert.deepEqual(errors,[]);
  assert.deepEqual(requests,[]);
  console.log('Offline Docs sidebar model OK: 300 px, fraction twice, focus, selection, stale response, permission denial, no document edits');
} finally { await browser.close(); }
