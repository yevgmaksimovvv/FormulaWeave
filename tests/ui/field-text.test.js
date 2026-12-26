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
test('Порядок подписей матрицы учитывает maxMatrixCols активного поля',()=>{
  const cells=Array.from({length:12},(_,i)=>'X'+i);
  const source='\\begin{matrix}'+cells.map(v=>'\\text{'+v+'}').join('&')+'\\end{matrix}';
  const markup='<mtable><mtr>'+cells.map(v=>'<mtd><mtext>'+v+'</mtext></mtd>').join('')+'</mtr></mtable>';
  const field=mock(source,markup);
  field.maxMatrixCols=12;
  const result=readFieldText(field);
  assert.equal(result.warning,undefined);
  assert.equal(result.source,source);
  // A stale 12-column map must not be used for a field with a 10-column limit.
  field.maxMatrixCols=10;
  assert.match(readFieldText(field,result).warning,/Сверьте/);
  field.maxMatrixCols=256;
  assert.equal(readFieldText(field).source,source);
  assert.equal(readFieldText(field).warning,undefined);
});

test('идентичные подписи связываются с ветвями, а не с текстом или именем XML-элемента',()=>{
  const input=tex`\overset{\text{AB}}{\underset{\text{AB}}{\text{AB}}}`;
  const xml=(base,lower,upper)=>'<munderover>'+[base,lower,upper].map(value=>'<mtext>'+value+'</mtext>').join('')+'</munderover>';
  const initial=readFieldText(mock(input,xml('AB','AB','AB')),null,null,input);
  const upper=readFieldText(mock(input,xml('AB','AB','AvB')),initial);
  assert.equal(upper.source,tex`\overset{\text{AvB}}{\underset{\text{AB}}{\text{AB}}}`);
  assert.equal(upper.warning,undefined);
  const other=tex`\underset{\text{AB}}{\overset{\text{AB}}{\text{AB}}}`;
  const lower=readFieldText(mock(other,xml('AB','AvB','AB')),initial);
  assert.equal(lower.source,tex`\underset{\text{AvB}}{\overset{\text{AB}}{\text{AB}}}`);
  const base=readFieldText(mock(other,xml('AvB','AB','AB')),lower);
  assert.equal(base.source,tex`\underset{\text{AB}}{\overset{\text{AB}}{\text{AvB}}}`);
  const collision=readFieldText(mock(other,xml('FWslot1','FWslot2','FWslot0')));
  assert.equal(collision.source,tex`\underset{\text{FWslot2}}{\overset{\text{FWslot0}}{\text{FWslot1}}}`);
  const malformed=xml('AB','AB','AvB').replaceAll('munderover','msubsup');
  assert.match(readFieldText(mock(input,malformed),initial).warning,/Сверьте/);
});

test('полная замена снимает только старое предупреждение об утрате текста',()=>{
  const session=createSession();
  const prior='Проверьте оформление при импорте.';
  const lost='Нужно сверить текст.';
  session.setDraft(tex`\text{A}\text{B}`,'latex',{context:'doc',warnings:[prior]});
  session.edit(tex`\text{AB}+z`,true,'latex',lost);
  assert.deepEqual(session.current.draft.warnings,[prior,lost]);
  session.edit('x+2',false,'latex','',true);
  assert.deepEqual(session.current.draft.warnings,[prior]);
  assert.equal(session.current.draft.context,'doc');
  session.undo();
  assert.deepEqual(session.current.draft.warnings,[prior,lost]);
  session.redo();
  assert.deepEqual(session.current.draft.warnings,[prior]);
});
