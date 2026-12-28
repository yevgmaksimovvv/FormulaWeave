import test from 'node:test';
import assert from 'node:assert/strict';
import { installExchange } from '../../src/word/exchange.js';
import * as core from '../../src/core/index.js';
import { parseFormula } from '../../src/core/index.js';
import { prepareFormulaCopy } from '../../src/clipboard/index.js';
import { Channel, omml } from './channel.js';

const entry = 'https://formulaweave.invalid/word-exchange.html';
const id = 'a'.repeat(32), token = 'b'.repeat(32);
const formula = '\\frac{\\sqrt{j+4}}{p-9}';

function frame(url = entry) {
  const win = { location: { href: url }, chrome: { webview: new Channel() } };
  win.top = win;
  return win;
}

function connected() {
  const win = frame();
  installExchange(win);
  const channel = win.chrome.webview;
  channel.reply({ kind: 'hello' }, id);
  assert.deepEqual(channel.sent.pop(), { id, kind: 'ready' });
  return channel;
}

test('Служебная страница не подключается в редакторе и не выдаёт команды до рукопожатия', () => {
  for (const url of ['file:///index.html', entry.replace('word-exchange', 'index'), entry + '#x',
    entry.replace('https:', 'http:'), entry.replace('formulaweave.invalid', 'example.invalid')]) {
    const win = frame(url);
    assert.equal(installExchange(win), null);
    assert.equal(win.chrome.webview.listeners.size, 0);
  }
  const embedded = frame();
  embedded.top = frame();
  assert.equal(installExchange(embedded), null);
  const win = frame();
  const close = installExchange(win);
  const channel = win.chrome.webview;
  channel.reply({ kind: 'copy', token, omml: omml(formula) }, id);
  channel.reply({ kind: 'hello', extra: 'x' }, id);
  channel.reply({ kind: 'hello' }, 'not-an-id');
  assert.deepEqual(channel.sent, []);
  channel.reply({ kind: 'hello' }, id);
  assert.equal(channel.sent.pop().kind, 'ready');
  channel.reply({ kind: 'hello' }, id);
  channel.reply({ kind: 'selection' }, id);
  channel.reply({ kind: 'insert', token }, id);
  channel.reply({ kind: 'copy', token: 'wrong', omml: omml(formula) }, id);
  assert.deepEqual(channel.sent, []);
  close();
  assert.equal(channel.listeners.size, 0);
});

test('Обычная дробь из Word передаётся одной строкой. Язык вычитки не требует подтверждения', () => {
  const channel = connected();
  const source = omml(formula);
  const runs = source.replace('<m:r>', '<m:r w:rsidR="0"><w:rPr><w:lang w:val="ru-RU"/><w:noProof/></w:rPr>');
  for (const xml of [source, runs]) {
    channel.reply({ kind: 'copy', token, omml: xml }, id);
    assert.deepEqual(channel.sent.pop(), { id, token, kind: 'copy', value: '\\(' + formula + '\\)' });
  }
});

test('При риске потерять стиль или структуру ответ не содержит текст формулы', () => {
  const channel = connected();
  for (const [source, reason] of [[omml('\\mathbf{w}'), 'style'], [omml('\\begin{matrix}m&1\\\\5&v\\end{matrix}'), 'matrix'],
    [omml('\\check{t}'), 'review'], [omml('\\binom{p}{q}'), 'binomial'], [omml('\\mathrm{g}'), 'style'],
    ['<!DOCTYPE x><x>private</x>', 'invalid'], ['x'.repeat(131073), 'invalid']]) {
    channel.reply({ kind: 'copy', token, omml: source }, id);
    assert.deepEqual(channel.sent.pop(), { id, token, kind: 'decline', value: reason });
  }
});

test('Из проверенных позиций получается одна формула OMML с правильными границами дроби', () => {
  const channel = connected();
  const spacers = '\x1a\x19\x19j+4\x1b\x1dp-9\x1b\x1e';
  const commands = [[1, '\\frac'], [2, '\\sqrt']];
  channel.reply({ kind: 'paste', token, spacers, commands }, id);
  const answer = channel.sent.pop();
  assert.equal(answer.id, id);
  assert.equal(answer.token, token);
  assert.equal(answer.kind, 'paste');
  assert.deepEqual(parseFormula(answer.value, 'omml').tree, parseFormula(formula, 'latex').tree);
  for (const invalid of [[], [commands[0], commands[0]], [[1, '\\unknown'], commands[1]], [null], {}, [[1, 7]],
    [[2, '\\sqrt'], [0, '\\frac']], [['1', '\\frac'], commands[1]], Array(513).fill(commands[0])]) {
    channel.reply({ kind: 'paste', token, spacers, commands: invalid }, id);
    assert.deepEqual(channel.sent.pop(), { id, token, kind: 'decline', value: 'invalid' });
  }
  channel.reply({ kind: 'paste', token, spacers, commands, external: 'private' }, id);
  assert.equal(channel.sent.pop().kind, 'decline');
});

test('Одна дробь из общей копии и отказ при расхождении представлений', () => {
  const tree = parseFormula('\\frac{x}{7}', 'latex').tree;
  const html = prepareFormulaCopy(tree, 'word', core).text;
  const text = prepareFormulaCopy(tree, 'latex', core).text;
  const channel = connected();
  const send = value => {
    channel.reply({kind:'paste', token, formula:JSON.stringify(value)}, id);
    return channel.sent.pop();
  };
  for (const plain of [text, '\\(' + text + '\\)']) {
    const reply = send({html,text:plain});
    assert.equal(reply.kind, 'paste');
    assert.equal(reply.value, omml('\\frac{x}{7}'));
  }
  for (const copy of [{html, text:'z'}, {html:html+html,text}, {html,text,extra:1},
    {html:html.replace('<mi>', '<mi onclick="x">'),text}, {html:'<img>',text}]) {
    assert.equal(send(copy).kind,'decline');
  }
});
