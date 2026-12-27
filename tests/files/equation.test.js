import test from 'node:test';
import assert from 'node:assert/strict';
import {readLocalFile} from '../../src/files/model.js';
import {openEquation} from '../../src/files/equation.js';

async function open(text, name='example.tex') {
  return openEquation(await readLocalFile(new File([text],name)));
}

const simple = '\\begin{equation}x^2\\label{first}\\end{equation}';

test('Обычная формула остаётся в редакторе, а equation получает свой диапазон', async () => {
  assert.equal(await open('x^2'),null);
  assert.equal(await open(simple,'example.txt'),null);
  const session = await open(simple);
  assert.equal(session.targets.length,1);
  assert.ok(session.change(session.targets[0],'3'));
  assert.equal(session.text,'\\begin{equation}x^3\\label{first}\\end{equation}');
});

test('UTF-8 с BOM, смещения UTF-16 и точное сравнение байтов после открытия копии', async () => {
  const prefix = '\uFEFF\\documentclass{article}\r\n\\begin{document}\r\n% Пояснение 𝑥\r\n\\begin{equation}\r\n  ';
  const suffix = '  \\label{first} % x^2\r\n\\end{equation}\r\n\\ref{first}\r\n\\end{document}\r\n';
  const original = prefix+'x^2 + x^2'+suffix;
  const session = await open(original,'пример.TeX');
  const offsets = [prefix.length+2, prefix.length+8];
  assert.deepEqual(session.targets.map(t=>[t.start,t.end,t.digit]),offsets.map(i=>[i,i+1,'2']));
  assert.equal(session.original,original);
  assert.equal(session.text,original);
  assert.equal(session.changed,false);
  assert.equal(session.canRedo,false);
  assert.equal(session.change(session.targets[1],'3'),true);
  assert.equal(session.changed,true);
  assert.equal(session.original,original);
  const expected = Buffer.from(original);
  const byte = Buffer.byteLength(prefix+'x^2 + x^');
  assert.equal(expected[byte],0x32);
  expected[byte] = 0x33;
  const copy = Buffer.from(session.text);
  assert.deepEqual(copy,expected);
  const reopened = await open(copy);
  assert.deepEqual(Buffer.from(reopened.original),expected);
  assert.equal(reopened.text,prefix+'x^2 + x^3'+suffix);
  assert.deepEqual(reopened.targets.map(t=>t.digit),['2','3']);
  assert.equal(reopened.changed,false);
  assert.equal(reopened.undo(),false);
});

test('Одна замена на копию, отмена, повтор и новая правка после отмены', async () => {
  const original = simple.replace('x^2','x^2+y^2');
  const session = await open(original);
  const [first,second] = session.targets;
  for (const digit of ['', '12', '３', '3\n', '2']) {
    assert.equal(session.change(first,digit),false);
  }
  assert.equal(session.change({...first,start:0,end:1},'3'),false);
  assert.equal(session.text,original);
  assert.equal(session.undo(),false);
  assert.equal(session.change(first,'0'),true);
  assert.equal(session.change(second,'9'),false);
  const edited = original.replace('x^2','x^0');
  assert.equal(session.text,edited);
  assert.equal(session.undo(),true);
  assert.equal(session.text,original);
  assert.equal(session.changed,false);
  assert.equal(session.canRedo,true);
  assert.equal(session.redo(),true);
  assert.equal(session.text,edited);
  assert.equal(session.canRedo,false);
  assert.equal(session.undo(),true);
  assert.equal(session.change(session.targets[1],'9'),true);
  assert.equal(session.redo(),false);
  assert.equal(session.text,original.replace('y^2','y^9'));
});

test('Неизвестный макрос или неоднозначный диапазон оставляют текст только для чтения', async () => {
  const macro = '\\unknown{x^2}';
  for (const original of [macro+simple,simple+macro,simple.replace('x^2','x^2+'+macro),
      simple+simple,simple+'\\ref{second}',simple.replace('x^2','x^2+\\text{'+macro+'}')]) {
    const session = await open(original);
    assert.deepEqual(session.targets,[]);
    const start = original.indexOf('2');
    assert.equal(session.change({start,end:start+1,digit:'2'},'3'),false);
    assert.equal(session.text,original);
    assert.equal(session.original,original);
    assert.equal(session.changed,false);
  }
});

test('Показываем только степени с однозначным диапазоном для замены', async () => {
  const input = simple.replace('x^2','x^{{2}}+y^2');
  const session = await open(input);
  assert.deepEqual(session.targets.map(t => t.start), [input.indexOf('y^2') + 2]);
  assert.ok(session.change(session.targets[0],'3'));
  assert.equal(session.text,input.replace('y^2','y^3'));
});
