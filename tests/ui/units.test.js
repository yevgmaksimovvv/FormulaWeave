import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from '../../src/session/index.js';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import { row, script, symbol, text } from '../../src/core/tree.js';
import { unitTree } from '../../src/session/units.js';

test('Единица требует команды, степень относится только к последнему сомножителю', () => {
  assert.deepEqual(parseFormula('m').tree, symbol('m'));
  const minusTwo = row([symbol('−'), symbol('2')]);
  const cases = [
    ['m', text('m')], ['м/с', text('м/с')], ['°C', text('°C')], ['°С', text('°С')],
    ['\u2009°C', text('\u2009°C')], ['кг м/с', text('кг м/с')],
    ['м/с²', row([text('м/'), script(text('с'), null, symbol('2'))])],
    ['kg·m·s⁻²', row([text('kg·m·'), script(text('s'), null, minusTwo)])],
  ];
  for (const [input, expected] of cases) {
    const unit = unitTree(input);
    assert.deepEqual(unit, expected, input);
    for (const format of ['latex', 'mathml', 'omml']) {
      const output = serializeFormula(unit, format);
      assert.deepEqual(parseFormula(output.text, format).tree, expected, input + ' ' + format);
      if (format === 'omml') assert.match(output.text, /<m:nor\/>/);
    }
  }
});

test('Единица не принимает формулу, команду или оборванную степень', () => {
  for (const value of ['', '\u2009', 'm\ns', 'x+y', '\\alpha', 'm^', 'm⁻', 'm^2^3', 'm'.repeat(129)]) {
    assert.throws(() => unitTree(value), JSON.stringify(value));
  }
});

test('Пробел после дроби сохраняет границу знаменателя, слово не делится на команды',()=>{
  const session=createSession();
  session.setDraft('1/2 m','ascii');
  session.applyUnit('1/2 m',3,5,' m');
  assert.deepEqual(session.current.draft.tree,row([parseFormula('1/2','ascii').tree,text(' m')]));
  session.setDraft('1/2m','ascii');
  session.applyUnit('1/2m',3,4,' m');
  assert.equal(session.current.draft.tree.type,'fraction');
  assert.deepEqual(session.current.draft.tree.denominator,row([symbol('2'),text(' m')]));
  session.setDraft('1/2\nm','ascii');
  session.applyUnit('1/2\nm',3,5,'m');
  assert.deepEqual(session.current.draft.tree,row([parseFormula('1/2','ascii').tree,text('m')]));
  session.setDraft('pim','ascii');
  assert.throws(()=>session.applyUnit('pim',2,3,'m'));
  assert.equal(session.current.draft.source,'pim');
});

test('После оформления и следующей правки предупреждение о комментарии сохраняется',()=>{
  const session=createSession();
  session.setDraft('x+m%note','latex');
  session.selectFormat('ascii');
  const source=serializeFormula(session.current.draft.tree,'ascii').text;
  session.applyUnit(source,source.length-1,source.length,'m');
  session.edit(session.current.draft.source+'+1');
  assert.match(session.current.draft.warnings.join(' '),/комментари/i);
  assert.equal(session.current.saved.source,'x+m%note');
});

test('Вставка в границу команды не отнимает аргумент у её соседа',()=>{
  for (const [source,position] of [['\\mathbf{x}',7],['\\frac{a}{b}',8],['x^2',1]]) {
    const session=createSession();
    session.setDraft(source,'latex');
    const before=session.current;
    assert.throws(()=>session.applyUnit(source,position,position,'m'));
    assert.equal(session.current,before);
  }
});
