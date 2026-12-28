import assert from 'node:assert/strict';
import { readings } from './readings.mjs';
import { build } from 'esbuild';

// The regular editor, including the Word adapter. Only the version 1 message
// channel is synthetic. No test hooks are exported by a production bundle.
async function fixture() {
  const {outputFiles} = await build({
    write:false, bundle:true, format:'iife', target:'es2022',
    entryPoints:['tests/ui/session-fixture.js'],
  });
  return outputFiles[0].text;
}

async function ime(page) {
  const cdp = await page.context().newCDPSession(page);
  return {
    compose:text=>cdp.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length}),
    commit:text=>cdp.send('Input.insertText',{text}),
  };
}

export async function sessions(browser,browserPage) {
  const script=await fixture();
  await readings(browser,browserPage,script);
  const open=name=>browserPage(browser,1140,800,1,true,script,name);
  const a=await open('session-a'), b=await open('session-b');
  const snapshot=ui=>ui.page.evaluate(()=>window.test.editor.getDraft());
  const {page,press,source,id,click,focused}=a;
  const {compose,commit}=await ime(page);
  for(const ui of [a,b]) await ui.page.evaluate(async()=>{
    window.test.webview.select('caret');
    await window.test.word.ready;
  });
  await b.press('Alt+1','b');
  const other=await snapshot(b);
  assert.equal(other.source,'b');
  assert.equal(await b.id('word-insert').isEnabled(),true);
  await page.bringToFront();
  await press('Alt+1','x','2','Shift+ArrowLeft');
  const before=await snapshot(a);
  assert.equal(before.source,'x2');
  await page.evaluate(()=>{
    // Take the request after typing. Only the unfinished composition can
    // expire it, the expression revision has not changed yet.
    window.test.pending=window.test.word.refresh();
  });
  await compose('3');
  await compose('34');
  assert.deepEqual(await snapshot(a),before);
  assert.ok(await id('undo').isDisabled());
  await page.evaluate(async()=>{
    const {editor,webview,pending,omml}=window.test;
    editor.setTarget(editor.getTarget());
    webview.select('equation',{omml:omml('y')});
    await pending;
  });
  assert.equal(await source(),'x2');
  assert.ok(await id('word-insert').isDisabled());
  assert.match(await id('notification').innerText(),/Черновик изменился/);
  assert.equal(await focused(),'editor');
  assert.ok(await id('editor').evaluate(el=>el===window.test.original));
  await commit('34');
  await page.waitForFunction(()=>document.querySelector('#source').value==='x34');
  assert.equal((await snapshot(a)).revision,before.revision+1);
  await press('Control+z');
  assert.equal(await source(),'x2');
  assert.equal(await id('editor').evaluate(el=>el.getValue(el.selection,'latex')),'2');
  const previous=await snapshot(a);
  await compose('42');
  await compose('');
  assert.deepEqual(await snapshot(a),previous);
  assert.equal(await id('editor').evaluate(el=>el.getValue(el.selection,'latex')),'2');
  await click('redo');
  assert.equal(await source(),'x34');
  assert.equal(await focused(),'editor');
  await click('undo');
  await press('Control+Shift+z');
  assert.equal(await source(),'x34');
  await press('Alt+2','End');
  const revision=(await snapshot(a)).revision;
  await compose('5');
  await compose('56');
  await page.evaluate(()=>window.test.editor.setTarget('latex'));
  assert.equal(await source(),'x3456');
  assert.equal((await snapshot(a)).revision,revision);
  assert.equal(await a.value(),'x34');
  await commit('56');
  assert.equal((await snapshot(a)).revision,revision+1);
  await press('Control+z');
  assert.equal(await source(),'x34');
  await press('Control+y','Alt+1','End','7');
  assert.equal(await source(),'x34567');
  await press('Alt+2','End','Shift+ArrowLeft');
  const start=await snapshot(a);
  await compose('98');
  await compose('');
  assert.deepEqual(await snapshot(a),start);
  assert.deepEqual(await id('source').evaluate(el=>[el.selectionStart,el.selectionEnd]),[5,6]);
  assert.equal(await source(),'x34567');
  assert.deepEqual(await snapshot(b),other);
  await press('Alt+1','End');
  await compose('е');
  await compose('ё');
  await commit('ё');
  assert.match(await source(),/ё/);
  await press('Control+z');
  assert.equal(await source(),'x34567');
  await b.page.bringToFront();
  await b.page.evaluate(()=>window.test.webview.reply({action:'tools.invalidated'},null));
  assert.ok(await b.id('word-insert').isDisabled());
  assert.deepEqual(await snapshot(b),other);
  await b.press('Control+z');
  assert.equal(await b.source(),'');
  await b.press('Control+y');
  assert.equal(await b.source(),'b');
  assert.ok(await b.id('word-insert').isDisabled());
  assert.equal(await source(),'x34567');
  await page.bringToFront();
  await delayedFieldInput(a);
  await pendingWrite(a);
  await changeDocument(a);
  await quickUndo(a);
  for (const ui of [a,b]) {
    assert.deepEqual(await ui.writes(),[]);
    await ui.finish();
  }
}

async function delayedFieldInput({page,source,id,press}) {
  await page.evaluate(async()=>{
    const {editor,word,webview,original,omml}=window.test;
    editor.setDraft('x','latex');
    editor.focus();
    const pending=word.refresh();
    original.insert('y',{format:'latex'});
    webview.select('equation',{omml:omml('z')});
    await pending;
  });
  assert.equal(await source(),'xy');
  assert.ok(await id('word-insert').isDisabled());
  assert.match(await id('notification').innerText(),/Черновик изменился/);
  await press('Control+z');
  assert.equal(await source(),'x');
  await press('Control+y');
  assert.equal(await source(),'xy');
}

async function pendingWrite({page,source,id,press}) {
  const valid=await page.evaluate(async()=>{
    const {editor,word,webview,original,omml}=window.test;
    editor.setDraft('x','latex');
    editor.focus();
    const pending=word.refresh();
    webview.select('caret');
    await pending;
    // Both changes precede their input events. Send the first edit and
    // preserve the second one when the previous version is acknowledged.
    original.insert('y',{format:'latex'});
    document.getElementById('word-insert').click();
    const sent=webview.sent.at(-1);
    original.insert('z',{format:'latex'});
    webview.select('equation',{omml:sent.omml});
    return sent.action==='insert' && sent.omml===omml('xy');
  });
  assert.ok(valid);
  assert.equal(await source(),'xyz');
  assert.match(await id('notification').innerText(),/предыдущую версию/);
  assert.ok(await id('word-insert').isDisabled());
  assert.equal(await page.evaluate(()=>window.test.editor.getDraft().context),null);
  await press('Control+z');
  assert.equal(await source(),'xy');
}

async function changeDocument({page,click,id,press}) {
  const snapshot=()=>page.evaluate(()=>window.test.editor.getDraft());
  const request=()=>page.evaluate(()=>window.test.webview.sent.at(-1));
  await page.evaluate(async()=>{
    const {word,webview,omml}=window.test;
    const pending=word.refresh();
    webview.select('equation',{documentId:'A',omml:omml('x')});
    await pending;
  });
  const a=await snapshot();
  await press('End','y');
  const edited=await snapshot();
  assert.equal(edited.context,a.context);
  await page.evaluate(async()=>{
    const {editor,word,webview}=window.test;
    window.test.editedKey=editor.getDraftKey();
    const pending=word.refresh();
    webview.select('caret',{documentId:'B'});
    await pending;
  });
  await click('word-insert');
  const sent=await request();
  assert.equal(sent.action,'insert');
  assert.equal(sent.documentId,'B');
  await page.evaluate(omml=>window.test.webview.select('equation',{documentId:'B',omml}),sent.omml);
  const b=await snapshot();
  assert.ok(b.context && b.context!==a.context);
  assert.deepEqual({...b,context:a.context},edited);
  assert.ok(await page.evaluate(()=>window.test.editedKey===window.test.editor.getDraftKey()));
  await click('undo');
  assert.equal((await snapshot()).context,a.context);
  await click('word-insert');
  assert.deepEqual(await request(),sent);
  assert.equal(await id('word-insert').innerText(),'Подтвердить замену');
  await click('redo');
  assert.equal((await snapshot()).context,b.context);
  await click('word-insert');
  const replace=await request();
  assert.equal(replace.action,'replace');
  assert.equal(replace.documentId,'B');
  await page.evaluate(omml=>window.test.webview.select('equation',{documentId:'B',omml}),replace.omml);
}

async function quickUndo({page,press,focused,source}) {
  // Hold MathLive's deferred focus bookkeeping until the quick edit and
  // Undo are complete. No wall-clock assumptions about keyboard speed.
  const time=Date.UTC(2026,0,1);
  await page.clock.install({time:new Date(time)});
  await page.clock.pauseAt(new Date(time+1000));
  await press('Alt+2');
  await page.clock.runFor(100);
  await page.evaluate(()=>{
    window.test.editor.setDraft('x2','latex');
    window.test.editor.focus();
  });
  await press('End','Shift+ArrowLeft','Alt+2','End','7','Control+z','8');
  assert.equal(await focused(),'source');
  assert.equal(await source(),'x28');
  await page.clock.runFor(100);
  assert.equal(await focused(),'source');
  await page.clock.resume();
}
