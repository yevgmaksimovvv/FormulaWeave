import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import { readFieldText, readExpandedFieldText } from '../../src/ui/field-text.js';
import {
  editableText, makeDraft, matchesVisualMatrices, matrixCursorShift, maxVisualMatrixCells,
} from '../../src/ui/model.js';

const tex=String.raw;
const table=(body,env='matrix')=>`\\begin{${env}}${body}\\end{${env}}`;
const line=count=>Array.from({length:count},(_,i)=>String(i+1)).join('&');

test('ограничение на холсте считает все ячейки формулы, включая вложенные',()=>{
  assert.equal(maxVisualMatrixCells,256);
  const inner=table(line(254),'pmatrix');
  for(const [text,allowed] of [
    [table(line(256)),true], [table(line(257)),false],
    [table('a&'+inner),true], [table('a&b&'+inner),false],
    [table(line(128))+'+'+table(line(128)),true],
    [table(line(128))+'+'+table(line(129)),false],
  ]) {
    for(const visual of [false,true]) {
      const draft=makeDraft(text,visual?'mathlive':'latex',{},visual);
      assert.equal(draft.source,text);
      assert.equal(draft.ready,true);
      assert.equal(editableText(draft)!==null,allowed);
      if(!allowed) assert.match(draft.previewWarnings.join(' '),/256 ячеек/);
    }
  }
});

test('прямоугольная сетка с пустой ячейкой доступна, дополнение и усечение строк запрещены',()=>{
  assert.ok(makeDraft(tex`\begin{matrix}p&\\&q\end{matrix}`).preview);
  for(const text of [table(tex`p&q\\r`),table(tex`p\\{}`)]) {
    const draft=makeDraft(text,'latex');
    assert.equal(draft.ready,true);
    assert.equal(draft.preview,null);
    assert.equal(draft.source,text);
    assert.deepEqual(draft.tree,parseFormula(text,'latex').tree);
    assert.match(draft.previewWarnings.join(' '),/Выровняйте строки|пустую строку/);
  }
});

test('сверка развёрнутого поля различает границы, порядок, значения, типы и скобки',()=>{
  const text=table(tex`x&\text{p}&\\y&z&t`,'cases');
  const draft=makeDraft(text,'latex');
  assert.equal(matchesVisualMatrices(draft,draft.preview),true);
  for(const actual of [
    text.replace('x&','1&'),text.replace('\\text{p}','p'),text.replace('y&z','z&y'),
    text.replace('&\\\\','&k\\\\'),text.replace('&\\\\','&\\placeholder{}\\\\'),
    text.replace('\\\\y&z&t',''),text.replaceAll('cases','matrix'),
    text.replaceAll('cases','Bmatrix'),text+'+'+table('w'),table('x&y\\\\z&t'), 'x', '\\frac{',
  ]) assert.equal(matchesVisualMatrices(draft,actual),false,actual);
});

test('одинаковая запись знака валюты не скрывает пропажу пробела или перестановку подписей',()=>{
  const source=table(tex`\text{A€ B}&\text{A€B}&\text{три  слова}`);
  const expanded=table(tex`\text{A\euro B}&\text{A\euro B}&\text{три слова}`);
  function read(values) {
    const field={value:source,maxMatrixCols:maxVisualMatrixCells,getValue(format) {
      if(format==='latex-expanded') return expanded;
      assert.equal(format,'math-ml');
      return '<mtable><mtr>'+values.map(v=>'<mtd><mtext>'+v+'</mtext></mtd>').join('')+'</mtr></mtable>';
    }};
    const current=readFieldText(field,null,null,source);
    return readExpandedFieldText(field,source,current);
  }
  assert.equal(read(['A€ B','A€B','три слова']),source);
  assert.equal(read(['A€B','A€ B','три слова']),null);
  assert.equal(read(['A€B','A€B','три слова']),null);
  assert.equal(read(['A€ B','A€B']),null);
});

test('явная скобка широкой системы нужна только полю MathLive',()=>{
  for(const count of [2,3,11,256]) {
    const input=table(line(count),'cases');
    const {tree}=parseFormula(input,'latex');
    assert.equal(serializeFormula(tree,'latex').text,input);
    const field=serializeFormula(tree,'mathlive');
    assert.deepEqual(field.warnings,[]);
    const expected=count===2 ? input : '\\left\\{'+table(line(count))+'\\right.';
    assert.equal(field.text,expected);
    assert.deepEqual(parseFormula(field.text,'mathlive').tree,tree);
    assert.equal(makeDraft(field.text,'mathlive',{},true).source,input);
    const mathml=serializeFormula(tree,'mathml').text;
    assert.equal(mathml.match(/>\{<\/mo>/g)?.length,1);
    assert.doesNotMatch(mathml,/>\}<\/mo>/);
    assert.equal(mathml.match(/<mtd>/g)?.length,count);
    assert.deepEqual(parseFormula(mathml,'mathml').tree,tree);
  }
  const draft=(n,env='cases')=>makeDraft(table(line(n),env),'latex');
  assert.equal(matrixCursorShift(draft(2),draft(3)),1);
  assert.equal(matrixCursorShift(draft(3),draft(2)),-1);
  assert.equal(matrixCursorShift(draft(3),draft(4)),0);
  assert.equal(matrixCursorShift(draft(2,'pmatrix'),draft(3,'pmatrix')),0);
});
