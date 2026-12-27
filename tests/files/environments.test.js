import test from 'node:test';
import assert from 'node:assert/strict';
import {readLocalFile} from '../../src/files/model.js';
import {openEquation} from '../../src/files/equation.js';

const open = async text => openEquation(await readLocalFile(new File([text],'article.tex')));
const prefix = '\uFEFF% 𝑥 и \\begin{align}f(x)&=9\\\\\r\n';
const cut = (text,{start,end}) => text.slice(start,end);

test('Ссылка в соседней строке, метка и подавление номера переживают замену одного аргумента',async()=>{
  for (const [name,left,right] of [
    ['align','f(x)&=1\\label{first}','g(x)&=\\eqref{first}\\notag'],
    ['gather','\\sin(x)=1\\label{first}','\\cos{x}=\\ref{first}\\nonumber'],
  ]) {
    const begin = '\\begin{'+name+'}', end = '\\end{'+name+'}';
    const rows = ['\r\n  '+left,' % & \\\\ f(x)\r\n  '+right+'\r\n'];
    const block = begin+rows.join('\\\\')+end;
    const source = prefix+block+'\r\nSee \\eqref{first}.';
    const start = source.indexOf(right)+right.indexOf('x');
    const session = await open(source);
    const [env] = session.environments;
    assert.equal(env.name,name);
    assert.equal(env.starred,false);
    assert.equal(cut(source,env),block);
    assert.deepEqual(env.rows.map(r=>cut(source,r)),rows);
    assert.deepEqual(env.rows.map(r=>r.alignments),name==='align' ?
      [[source.indexOf('&=1')],[source.indexOf('&=\\')]] : [[],[]]);
    assert.deepEqual(session.targets.map(t=>[t.kind,t.value]),[['argument','x'],['argument','x']]);
    const target = session.targets[1];
    assert.deepEqual([target.start,target.end],[start,start+1]);
    for (const bad of ['','x','x&y','x}','x\\\\y','\\label{x}','z\n']) assert.equal(session.change(target,bad),false);
    assert.equal(session.change({...target},'z'),false);
    assert.ok(session.change(target,'z'));
    assert.equal(session.change(session.targets[0],'z'),false);
    const expected = Buffer.from(source);
    expected[Buffer.byteLength(source.slice(0,start))] = 'z'.charCodeAt(0);
    assert.deepEqual(Buffer.from(session.text),expected);
    assert.deepEqual((await open(expected)).environments,session.environments);
    assert.ok(session.undo());
    assert.equal(session.text,source);
    assert.ok(session.redo());
    assert.deepEqual(Buffer.from(session.text),expected);
  }
});

test('cases сохраняет свои строки внутри equation, а текст и комментарии не дают ложных целей',async()=>{
  const inner = '\\begin{cases}f(x)&x>0\\\\g(x)&x<0\\end{cases}';
  const source = prefix+'\\begin{equation}y='+inner+'\\tag{A}\\label{piece}\\end{equation}\n'+
    '\\begin{align*}a&=\\text{f(x) \\& z}+{\\cos{t}}\\\\b&=x^2\\end{align*}\n'+
    '\\begin{gather*}c=3\\\\d=4\\end{gather*}\n\\begin{equation*}e=5\\end{equation*}';
  const session = await open(source);
  assert.deepEqual(session.environments.map(e=>[e.name,e.starred,e.rows.map(r=>r.alignments.length)]),[
    ['equation',false,[0]],['cases',false,[1,1]],['align',true,[1,1]],['gather',true,[0,0]],['equation',true,[0]],
  ]);
  assert.equal(cut(source,session.environments[1]),inner);
  assert.deepEqual(session.targets.map(t=>[t.kind,cut(source,t)]),[
    ['argument','x'],['argument','x'],['argument','t'],['exponent','2'],
  ]);
  assert.ok(session.change(session.targets[1],'y'));
  assert.equal(session.text,source.replace('g(x)','g(y)'));
});

test('Неизвестный фрагмент и несовпадающий конец сохраняют исходник и показывают место',async()=>{
  for (const bad of ['\\unknown{g(x)}','\\end{gather}']) {
    const source = prefix+'\\begin{align}f(x)&=1'+bad+(bad.startsWith('\\unknown')?'\\end{align}':'');
    const session = await open(source);
    assert.ok(session.issue.message.trim());
    assert.ok(session.issue.start<source.indexOf(bad)+bad.length && session.issue.end>source.indexOf(bad));
    assert.deepEqual(session.targets,[]);
    assert.equal(session.repair('\\end{align}'),false);
    assert.equal(session.text,source);
  }
});

test('Ручное исправление добавляет только подходящий конец и допускает отмену',async()=>{
  const body = '\\begin{align}f(x)&=1\\\\\r\ng(x)&=2';
  const close = '\\end{align}';
  for (const [left,insert,right] of [
    [prefix+'\\begin{document}\r\n'+body+'\r\n',close,'\\end{document}\r\n'],
    [prefix+body,close,''],
    [prefix+body+' % хвост','\r\n'+close,''],
  ]) {
    const session = await open(left+right);
    assert.deepEqual(session.targets,[]);
    assert.equal(session.missing,close);
    for (const bad of ['\\end{align*}',close+' ',close+'\\input{x}']) assert.equal(session.repair(bad),false);
    assert.equal(session.text,left+right);
    assert.ok(session.repair(close));
    const expected = left+insert+right;
    assert.deepEqual(Buffer.from(session.text),Buffer.from(expected));
    assert.equal((await open(session.text)).targets.length,2);
    assert.ok(session.undo());
    assert.equal(session.text,left+right);
    assert.ok(session.redo());
    assert.equal(session.text,expected);
  }
});

test('У аргумента команды и правой части дроби разные границы',async()=>{
  for (const fragment of ['\\frac f{x}', '\\frac{a}f(x)', 'x^f(x)', '\\frac+f(x)', '\\frac + f(x)']) {
    const source = '\\begin{equation}'+fragment+'+g(x)\\end{equation}';
    const session = await open(source);
    assert.deepEqual(session.targets.map(t=>t.start), [source.indexOf('g(x)')+2],fragment);
    assert.ok(session.change(session.targets[0],'z'));
    assert.equal(session.text,source.replace('g(x)','g(z)'));
  }
});
