import assert from 'node:assert/strict';
import test from 'node:test';
import { assess, paired, routes, summarize } from '../../bench/flow.mjs';

// Independent synthetic traces, including the middle of an interrupted run.
function trace(route='FormulaWeave',round=1,first=100) {
  const events = [], marks = {}, writes = [];
  const plain = route === 'MathLive';
  let ms = 0;
  function press(...sequence) {
    for (const key of sequence) events.push({key,ms:++ms,frameMs:1,inField:true});
  }
  function click(click,control) { events.push({click,control,ms:++ms}); }
  function mark(step,at,digit) {
    ms = at;
    marks[step] = {ms,count:events.length,canCopy:plain ? null : !!digit,target:plain ? null : 'word',
      focus:true,writeCount:writes.length,
      latex:digit ? '\\frac{\\sqrt{x+1}}{y-' + digit + '}' : ''};
  }
  if (plain) click('MATH-FIELD','field');
  mark('ready',plain ? 15 : 10);
  if (route === 'Palette') {
    click('palette','Дробь');
    click('palette','Корень');
    press('x','+','1','Tab','y','-','2');
  } else press(...'sqrtx+1','ArrowRight','/','y','-','2');
  mark('first',first,2);
  press('Backspace','3');
  mark('edited',first+10,3);
  if (plain) {
    for (const control of ['menu-toggle','menu-copy','menu-mathml']) click('MATH-FIELD',control);
  } else click('copyAs','copyAs');
  const xml = '<mfrac><msqrt><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow></msqrt>' +
    '<mrow><mi>y</mi><mo>-</mo><mn>3</mn></mrow></mfrac>';
  writes.push(plain ? xml : '<math xmlns="http://www.w3.org/1998/Math/MathML">'+xml+'</math>');
  mark('copy',first+20,3);
  press('Backspace','4');
  mark('reedit',first+30,4);
  return {route,round,events,marks,writes,errors:[]};
}

test('the first result needs its expected prefix, focus, copy state and field events',() => {
  for (const route of routes) {
    const actual = assess(trace(route));
    assert.equal(actual.ok,true);
    assert.equal(actual.marks.first.keys,route === 'Palette' ? 7 : 12);
    for (const change of [
      t => {t.marks.first.count = 0;},
      t => {t.marks.first.keys = 0;},
      t => {t.marks.first.ms = 0;},
      t => {t.marks.first.focus = false;},
      t => {t.marks.first.canCopy = false;},
      t => {t.marks.first.target = 'docs';},
      t => {t.marks.first.writeCount = 1;},
      t => {t.events.find(e => e.key).inField = false;},
      t => {t.events.find(e => e.key).ms = 101;},
    ]) {
      const t = trace(route);
      change(t);
      assert.equal(assess(t).stages.first.ok,false);
    }
  }
});

test('the target and position of each click matter',() => {
  const app = trace();
  app.events.find(e => e.click).click = 'other';
  assert.equal(assess(app).stages.copy.ok,false);
  const field = trace('MathLive');
  field.events.find(e => e.control === 'menu-mathml').control = 'menu-latex';
  assert.equal(assess(field).ok,false);
  const palette = trace('Palette');
  [palette.events[0].control,palette.events[1].control] = ['Корень','Дробь'];
  assert.equal(assess(palette).stages.first.ok,false);
  const moved = trace();
  const index = moved.events.findIndex(e => e.click);
  moved.events.splice(index-1,0,moved.events.splice(index,1)[0]);
  assert.equal(assess(moved).ok,false);
});

test('a late timeout keeps first and copy; an early timeout skips subsequent steps',() => {
  const early = trace(), late = trace(), wrong = trace();
  delete late.marks.reedit;
  late.faults = [{step:'reedit',message:'timeout'}];
  early.marks = {ready:early.marks.ready};
  early.events = [];
  early.writes = [];
  wrong.marks.edited.latex = 'x';
  const runs = [late,early,wrong,trace()].map(assess);
  assert.equal(wrong.stages.reedit.ok,true);
  assert.equal(wrong.stages.edited.ok,false);
  const s = summarize(runs);
  assert.deepEqual([s.attempts,s.failures,s.successes],[4,3,1]);
  assert.deepEqual([s.ms.first.n,s.ms.entry.n,s.ms.throughCopy.n,s.ms.total.n],[3,3,2,1]);
  assert.deepEqual([s.stages.reedit.attempts,s.stages.reedit.skipped,s.stages.reedit.successes],[3,1,2]);
  assert.equal(s.counts.first.keys.n,3);
  assert.equal(s.standalone,3);
  assert.deepEqual(s.checkpoints,{planned:20,attempts:17,successes:14,failures:3,skipped:3,faults:4});
});

test('pair matching uses round numbers, keeps ties and excludes only incomplete pairs',() => {
  const a = (round,ms) => assess(trace('MathLive',round,ms));
  const b = (round,ms) => assess(trace('FormulaWeave',round,ms));
  const unpaired = trace('FormulaWeave',4,125);
  unpaired.marks.first.focus = false;
  const rows = [a(1,140),a(2,100),b(3,170),a(3,130),b(2,100),b(1,120),a(4,130),assess(unpaired)];
  const data = paired(rows)[0];
  assert.deepEqual(data.ms.first,{n:3,median:0,excluded:1,leftWins:1,rightWins:1,ties:1});
  assert.equal(data.ms.entry.median,-5);
  assert.equal(data.ms.ready.n,4);
  assert.equal(data.ms.total.n,3);
  assert.throws(() => paired([...rows,rows[0]]),/Duplicate/);
});
