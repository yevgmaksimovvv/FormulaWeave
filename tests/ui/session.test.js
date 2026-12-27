import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/session/index.js';
import { installWord } from '../../src/word/index.js';
import { Channel, omml } from '../word/channel.js';
import { connectField } from '../../src/session/field.js';

const selection = (start,end=start) => ({ranges:[[start,end]],direction:'forward'});

// Same three operations as the real field. A changed value may cause many
// input notifications. Repainting an unchanged version would erase the IME.
function mount() {
  const session = createSession();
  let events, pending, visible = '', range;
  const paints = [], changes = [];
  const binding = connectField(session,{
    listen(callbacks) { events = callbacks; },
    show(text,selected) {
      paints.push(text);
      visible = text;
      range = selected;
      pending = null;
    },
    read() {
      const edit = pending;
      pending = null;
      return edit;
    },
  },()=>changes.push(session.revision),()=>binding.show());
  function stage(source) {
    visible = source;
    pending = {source,selection:selection(source.length)};
  }
  function type(source) {
    stage(source);
    events.input();
    events.input();
  }
  function command(name) {
    const changed = session.run(name);
    binding.show();
    return changed;
  }
  return {session,events,stage,type,command,paints,changes,refresh:binding.show,checkpoint:binding.checkpoint,
    get visible() {return visible;}, get range() {return range;}};
}

test('Ввод и композиция дают по одному шагу, два сеанса не делят курсор, версию или историю',()=>{
  const a=mount(), b=mount();
  a.type('x');
  a.type('x2');
  b.type('b');
  const range=selection(1,2);
  a.events.select(range);
  range.ranges[0][0]=0;
  const {session}=a;
  const before=session.checkpoint(), other=b.session.checkpoint();
  a.events.start();
  a.type('x3');
  a.type('x34');
  a.events.select(selection(3));
  a.refresh();
  assert.equal(a.visible,'x34');
  assert.equal(session.current.draft.source,'x2');
  assert.deepEqual(session.current.selection,selection(1,2));
  assert.equal(session.revision,2);
  assert.equal(session.can('undo'),false);
  assert.equal(a.command('undo'),false);
  assert.equal(a.command('clear'),false);
  assert.equal(session.bindDraftContext(2,'late'),false);
  assert.throws(()=>session.setDraft('y','latex'),/Завершите ввод/);
  assert.equal(before(),false);
  assert.equal(other(),true);
  assert.ok(b.command('undo'));
  assert.equal(b.visible,'');
  assert.equal(session.endComposition('source'),false);
  a.events.end(false);
  a.events.input();
  assert.deepEqual(a.paints,['']);
  assert.deepEqual(a.changes,[1,2,3]);
  assert.equal(session.current.draft.source,'x34');
  const after=session.checkpoint();
  assert.ok(a.command('undo'));
  assert.equal(a.visible,'x2');
  assert.deepEqual(a.range,selection(1,2));
  assert.ok(a.command('redo'));
  assert.equal(a.visible,'x34');
  assert.equal(after(),false);
  assert.equal(session.revision,5);
  assert.ok(b.command('redo'));
  assert.equal(b.visible,'b');
  assert.equal(b.session.revision,3);
  assert.equal(a.visible,'x34');
});

test('Отказ от композиции возвращает выделение, сохраняет повтор и отзывает отложенный результат',()=>{
  const a=mount();
  a.type('x2');
  a.events.select(selection(1,2));
  a.type('x5');
  a.command('undo');
  const current=a.session.checkpoint();
  a.events.start();
  const during=a.session.checkpoint();
  a.type('x6');
  a.events.end(true);
  a.events.input();
  assert.equal(a.visible,'x2');
  assert.deepEqual(a.range,selection(1,2));
  assert.equal(a.session.revision,3);
  assert.equal(current(),false);
  assert.equal(during(),false);
  assert.ok(a.command('redo'));
  assert.equal(a.visible,'x5');
});

test('Смена представления и выделения не пишет поле, привязка цели не меняет историю',()=>{
  const a=mount();
  const {session}=a;
  session.setDraft('  x+2  ','latex');
  a.refresh();
  const current=session.checkpoint();
  const count=a.paints.length;
  session.selectFormat('omml');
  a.events.select(selection(1));
  a.refresh();
  assert.ok(current());
  assert.equal(session.bindDraftContext(1,'doc1'),true);
  assert.equal(current(),false);
  a.refresh();
  assert.equal(a.paints.length,count);
  assert.equal(session.revision,1);
  assert.equal(session.current.draft.source,'  x+2  ');
  assert.ok(a.command('clear'));
  assert.ok(a.command('undo'));
  assert.equal(session.current.draft.source,'  x+2  ');
  assert.equal(session.current.view,'omml');
  assert.equal(session.current.draft.context,'doc1');
  assert.deepEqual(a.range,selection(1));
});

test('Ответ Word во время композиции устарел, отзыв цели и локальная отмена независимы',async t=>{
  const a=mount();
  a.type('x');
  const {session}=a;
  const webview=new Channel(), actions={};
  const notices=[];
  const editor={
    checkpoint:session.checkpoint,
    getDraft:()=>({...session.current.draft,revision:session.revision}),
    setDraft:()=>assert.fail('Запоздалый результат не должен открывать формулу'),
    addAction(options) {return actions[options.id]={...options,remove() {}};},
    onChange:()=>()=>{},
    notify:message=>notices.push(message),
  };
  const host=installWord(editor,{webview});
  t.after(()=>host.dispose());
  webview.select('caret');
  await host.ready;
  const write=actions['word-insert'];
  assert.equal(write.disabled,false);
  const pending=host.refresh();
  a.events.start();
  a.type('xy');
  webview.select('equation',{omml:omml('q')});
  await pending;
  assert.match(notices.at(-1),/Черновик изменился/);
  assert.equal(write.disabled,true);
  a.events.end(false);
  assert.equal(session.current.draft.source,'xy');
  const next=host.refresh();
  webview.select('caret');
  await next;
  assert.equal(write.disabled,false);
  const before=session.current;
  webview.reply({action:'tools.invalidated'},null);
  assert.equal(write.disabled,true);
  assert.equal(session.current,before);
  assert.ok(a.command('undo'));
  assert.ok(a.command('redo'));
  await write.onClick();
  assert.equal(webview.sent.length,3);
  assert.equal(a.visible,'xy');
});

test('Отказ от композиции не удаляет последнюю правку до отложенного input',()=>{
  const a=mount();
  a.type('x');
  a.stage('xy');
  a.events.start();
  a.events.end(true);
  a.events.input();
  assert.equal(a.visible,'xy');
  assert.equal(a.session.current.draft.source,'xy');
  assert.deepEqual(a.changes,[1,2]);
  assert.ok(a.command('undo'));
  assert.equal(a.visible,'x');
  assert.ok(a.command('redo'));
  assert.equal(a.visible,'xy');
});

test('Запрос и ответ сверяют отложенное изменение поля до события input',()=>{
  const a=mount();
  a.type('x');
  a.stage('xy');
  const current=a.checkpoint();
  assert.equal(a.session.current.draft.source,'xy');
  assert.ok(current());
  a.stage('xyz');
  assert.equal(current(),false);
  a.events.input();
  assert.deepEqual(a.changes,[1,2,3]);
  assert.equal(a.session.current.draft.source,'xyz');
});

test('При смене документа привязка требует прежний контекст и меняет только текущий снимок',()=>{
  const session=createSession();
  session.setDraft('x','latex',{context:'A'});
  session.setAppearance({variant:'bold'});
  const before=session.revision, current=session.checkpoint();
  assert.equal(session.bindDraftContext(before,'B'),false);
  assert.equal(session.bindDraftContext(before,'B','other'),false);
  assert.equal(session.bindDraftContext(before-1,'B','A'),false);
  assert.ok(session.bindDraftContext(before,'B','A'));
  assert.equal(current(),false);
  assert.equal(session.bindDraftContext(before,'C','A'),false);
  assert.equal(session.revision,before);
  assert.equal(session.current.draft.context,'B');
  assert.equal(session.current.draft.appearance.base.context,'B');
  assert.equal(session.current.saved.context,'B');
  assert.ok(session.undo());
  assert.equal(session.current.draft.context,'A');
  assert.ok(session.redo());
  assert.equal(session.current.draft.context,'B');
});

test('Одна отмена доступна даже при замене текста, превышающего лимит истории',()=>{
  const text = 'x'.repeat(800001);
  for (const replace of [
    session => session.recover({source:'x+1',format:'latex',variant:null,color:null}),
    session => session.setDraft('x+1','latex',{context:null}),
  ]) {
    const session = createSession();
    session.edit('before');
    session.edit(text);
    assert.equal(session.current.draft.ready,false);
    assert.equal(session.current.draft.source,text);
    replace(session);
    assert.equal(session.current.draft.source,'x+1');
    assert.equal(session.undo(),true);
    assert.equal(session.current.draft.source,text);
    assert.equal(session.canUndo,false);
    assert.equal(session.redo(),true);
    assert.equal(session.current.draft.source,'x+1');
  }
});
