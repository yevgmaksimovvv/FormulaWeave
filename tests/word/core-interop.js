// Started by Run.ps1 with a freshly compiled test runner, never a Word instance.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import {
  accent, enclosure, fence, fn, fraction, matrix, nary, root, row, script, style, symbol, text, variants,
} from '../../src/core/tree.js';
import { createWordClient } from '../../src/word/client.js';
import { Channel } from './channel.js';

const x = symbol('x'), y = symbol('y'), a = symbol('4'), empty = row([]);
const examples = [];

function add(name, tree) { examples.push({ name, tree }); }

for (const [format, source] of [
  ['auto', '\\frac{\\sqrt{x+1}}{y-2}'],
  ['latex', '\\left(p\\middle|q\\middle|r\\right)'],
  ['mathlive', '\\sum_{n=0}^{k}n^2'],
  ['unicodemath', '{x∣x>0}'],
  ['ascii', 'sqrt(x+4)/(z-3)'],
  ['mathml', '<math><msubsup><mi>v</mi><mn>4</mn><mi>p</mi></msubsup></math>'],
  ['omml', '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>∂</m:t></m:r></m:oMath>'],
]) add('input ' + format, parseFormula(source, format).tree);

add('row, identifiers, text, XML escapes and non-BMP', row([x, symbol('≤'), a, text(' «текст» <&> 𝑧 ')]));
for (const bar of ['bar', 'skw', 'noBar', 'lin']) add('fraction ' + bar, fraction(root(x), y, bar));
add('root with degree', root(fraction(x, y), a));
for (const position of ['side', 'limits', 'pre']) {
  for (const [sub, sup] of [[a, y], [a, null], [null, y]]) {
    add('script ' + position + ' ' + !!sub + ' ' + !!sup, script(x, sub, sup, position));
  }
}
for (const op of ['∫', '∏', '∑', '⋃']) {
  for (const position of ['side', 'limits']) {
    for (const [sub, sup] of [[null, null], [a, y], [a, null], [null, y]]) {
      add('operator ' + op + ' ' + position + ' ' + !!sub + ' ' + !!sup, nary(op, sub, sup, x, position));
    }
  }
}
add('function', fn(symbol('sin', 'identifier'), x));
add('function with limit', fn(script(symbol('lim', 'identifier'), y, null, 'limits'), root(x)));
for (const count of [1, 2, 3, 64, 65]) {
  const expression = '{' + Array(count).fill('u').join('∣') + '}';
  const source = parseFormula(expression, 'unicodemath').tree;
  const output = serializeFormula(source, 'omml');
  assert.equal((output.text.match(/<m:e>/g) ?? []).length, count > 64 ? 1 : count);
  assert.equal(output.warnings.length > 0, count > 64);
  add('fence fields ' + count, source);
}
add('nested delimiters', fence('(', row([x, symbol('∣'), fence('[', row([x, symbol('∣'), y]), ']')]), ')'));
add('one side open', fence('{', x, ''));
add('matrix with empty cells', matrix([[empty, x], [y, empty]]));
add('matrix with only placeholders', matrix([[empty, empty], [empty, empty]]));
add('64 columns', matrix([Array(64).fill(x)]));
add('lines', matrix([[fraction(x, y)], [root(a)]], () => {}, 'equations'));
for (const [mark, side] of [['¯', 'over'], ['̲', 'under'], ['́', 'over'], ['⏞', 'over'], ['⏟', 'under']]) {
  add('accent ' + mark, accent(x, mark, side));
}
for (const variant of variants) {
  add('symbol ' + variant, style(y, variant, '#F08B12'));
  add('text ' + variant, style(text(' Итого '), variant, '#0000FF'));
}
for (const notation of ['box', 'cancel', 'phantom']) add('enclosure ' + notation, enclosure(x, notation));

const account = new Set();
const host = spawn(process.argv[2], ['--bridge'], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
const ended = once(host, 'close');
const pipe = createInterface({ input: host.stdout });
const webview = new Channel();
webview.postMessage = data => host.stdin.write(JSON.stringify(data) + '\n');
pipe.on('line', line => {
  const message = JSON.parse(line);
  webview.reply(message, message.id);
});
const client = createWordClient({ webview, timeoutMs: 10000 });
try {
  let target = await client.selection();
  assert.equal(target.kind, 'caret');
  for (const { name, tree } of examples) {
    const { text: xml } = serializeFormula(tree, 'omml');
    for (const [, tag] of xml.matchAll(/<([mw]:\w+)/gu)) account.add(tag);
    const expected = parseFormula(xml, 'omml');
    try {
      target = await client.insert({ revision: target.revision, omml: xml });
    } catch (error) {
      throw new Error('Rejected core output for ' + name, { cause: error });
    }
    assert.equal(target.kind, 'equation');
    const actual = parseFormula(target.omml, 'omml');
    assert.deepEqual(actual.tree, expected.tree, name);
    assert.deepEqual(actual.warnings, expected.warnings, name);
  }
  const required = ('oMath r rPr nor scr sty t f fPr type num den rad radPr degHide deg e sPre sub sup ' +
    'limLow limUpp lim sSubSup sSub sSup nary naryPr chr limLoc subHide supHide func fName d dPr ' +
    'begChr endChr eqArr m mr bar barPr pos acc accPr groupChr groupChrPr vertJc phant phantPr ' +
    'show borderBox borderBoxPr hideTop hideBot hideLeft hideRight strikeBLTR').split(' ').map(tag => 'm:' + tag);
  assert.deepEqual(account, new Set([...required, 'w:rPr', 'w:b', 'w:i', 'w:color']));

  // Malformed wire data must not replace the valid equation from the preceding test.
  const malformed = serializeFormula(fence('(', x, ')'), 'omml').text.replace('<m:e>', '<m:e/>'.repeat(64) + '<m:e>');
  await assert.rejects(client.insert({ revision: target.revision, omml: malformed }), /структура/);
  const intact = await client.selection();
  assert.equal(intact.omml, target.omml);
  console.log('JS core → Word client → C# bridge → Flat OPC → JS core: ' +
    examples.length + ' examples, ' + account.size + ' XML elements, malformed input rejected.');
} finally {
  client.dispose();
  host.stdin.end();
  const [code] = await ended;
  assert.equal(code, 0);
}
