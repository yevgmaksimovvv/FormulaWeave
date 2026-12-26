import test from 'node:test';
import assert from 'node:assert/strict';
import {readFieldText} from '../../src/ui/field-text.js';
import {createSession} from '../../src/ui/session.js';

const tex=String.raw;
const mock=(value,markup)=>({value,getValue(format) {
  assert.equal(format,'math-ml');
  return markup;
}});

test('текстовые узлы сохраняют пробелы, соседняя математика остаётся из LaTeX',()=>{
  const same=tex`1\mod2+\text{A\euro B}`;
  const a=readFieldText(mock(same,'<mrow><mn>1</mn><mo>+</mo><mtext>A€B</mtext></mrow>'));
  const b=readFieldText(mock(same,'<mrow><mn>1</mn><mo>+</mo><mtext>A€ B</mtext></mrow>'),a);
  assert.equal(a.source,tex`1\mod2+\text{A€B}`);
  assert.equal(b.source,tex`1\mod2+\text{A€ B}`);
  assert.notEqual(a.signature,b.signature);
  assert.equal(b.warning,undefined);
});

test('текстовые команды и разметка экранируются, неизвестные имена остаются инертными',()=>{
  const markup='<mtext>&lt;Panel&gt;\\unknown &amp; #1 {a} 50%&lt;/Panel&gt;</mtext>';
  const result=readFieldText(mock(tex`\text{x}`,markup));
  assert.equal(result.source,tex`\text{<Panel>\textbackslash{}unknown \& \#1 \{a\} 50\%</Panel>}`);
});

test('при несовпадающих границах или некорректной разметке нужно подтверждение и доступен исходник',()=>{
  const input=tex`\text{A€B}`;
  for(const bad of [
    '<!DOCTYPE foo><mtext>x</mtext>', '<mtext>&custom;</mtext>', '<mtext><mi>x</mi></mtext>',
    '<mtext>1</mtext><mtext>2</mtext>', '<mtext>', '<mi>text</mi>',
  ]) {
    const session=createSession();
    session.setDraft(input,'latex');
    const result=readFieldText(mock(input+'+z',bad));
    assert.match(result.warning,/Сверьте/);
    session.edit(result.source,true,'latex',result.warning);
    assert.ok(session.current.draft.warnings.includes(result.warning));
    assert.ok(session.restore());
    assert.equal(session.current.draft.source,input);
  }
});
