import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../../src/session/index.js';
import { parseFormula, serializeFormula } from '../../src/core/index.js';

test('Вид сохраняет дерево, выбор прочтения занимает один шаг отмены',()=>{
  const s=createSession(), source=' x/y ';
  s.edit(source);
  const {draft,readings}=s.current, revision=s.revision, valid=s.checkpoint();
  assert.equal(draft.format,'ascii');
  for(const [key,format] of [['fraction','ascii'],['slash','latex']]) {
    const sample=readings[key];
    assert.ok(sample.ready);
    assert.equal(sample.source,source);
    assert.deepEqual(sample.tree,parseFormula(source,format).tree);
  }
  assert.notDeepEqual(readings.fraction.tree,readings.slash.tree);
  assert.equal(s.chooseReading('constructor'),false);
  s.selectFormat('mathml');
  assert.equal(s.revision,revision);
  assert.ok(valid());
  assert.equal(s.current.draft,draft);
  assert.deepEqual(draft.warnings,[]);
  assert.equal(s.chooseReading('slash'),true);
  assert.equal(s.revision,revision+1);
  assert.ok(!valid());
  assert.equal(s.current.view,'auto');
  assert.equal(s.current.draft.format,'latex');
  assert.equal(s.current.draft.source,source);
  assert.deepEqual(s.current.draft.tree,readings.slash.tree);
  assert.ok(s.undo());
  assert.equal(s.current.view,'mathml');
  assert.equal(s.current.draft,draft);
  assert.ok(s.redo());
  assert.deepEqual(s.current.draft.tree,readings.slash.tree);
  s.edit('a/b');
  assert.equal(s.current.draft.format,'latex');
  assert.ok(s.chooseReading('fraction'));
  s.edit('b/c');
  assert.equal(s.current.draft.format,'ascii');
});

test('Выбор в Авто не переопределяет формат, синтаксис или переданное дерево',()=>{
  const fraction=parseFormula('x/y','ascii').tree;
  for(const [source,format,tree] of [
    ['x/y','ascii'],['x/y','unicodemath'],['x/y','latex'],['x/y','auto',fraction],
    ['sqrt(x+1)/(y-2)','auto'],['\\frac{x}{y}','auto'],['\\(x/y\\)','auto'],
    ...['mathml','omml'].map(f=>[serializeFormula(fraction,f).text,'auto']),
  ]) {
    const s=createSession(format==='latex'?'fraction':'slash');
    s.setDraft(source,format,{tree});
    const {draft}=s.current;
    assert.ok(draft.ready,source);
    assert.equal(s.current.readings,undefined,source);
    assert.deepEqual(draft.tree,tree??parseFormula(source,format).tree);
    const revision=s.revision;
    assert.equal(s.chooseReading('slash'),false);
    assert.equal(s.revision,revision);
  }
});

test('Предпочтение охватывает Unicode, а возврат относится к последнему вводу',()=>{
  const s=createSession();
  s.edit('x/y');
  assert.ok(s.chooseReading('slash'));
  s.edit('α/β');
  assert.ok(s.current.readings);
  assert.equal(s.current.draft.format,'latex');
  assert.deepEqual(s.current.draft.tree,parseFormula('α/β','latex').tree);
  assert.ok(s.chooseReading('fraction'));
  assert.equal(s.current.draft.format,'unicodemath');
  assert.ok(s.restore());
  assert.equal(s.current.draft.source,'α/β');
  s.selectFormat('auto');
  s.edit('x/y');
  assert.ok(s.chooseReading('slash'));
  s.edit('a/b');
  assert.ok(s.chooseReading('fraction'));
  assert.ok(s.restore());
  assert.equal(s.current.draft.source,'a/b');
  assert.equal(s.current.draft.format,'latex');
});
