import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../src/core/index.js';
import { argumentAdvice } from '../../src/clipboard/arguments.js';
import { prepareFormulaCopy, readDocsEquation } from '../../src/clipboard/index.js';
import { decodeCommands } from '../../src/clipboard/docs.js';
import { makeDraft, prepareCopy } from '../../src/ui/model.js';
import { fraction, integral, logarithm, sine, styledFunction, sum } from './samples.js';

const prepare = (tree, target) => prepareFormulaCopy(tree, target, core);
const parse = str => core.parseFormula(str, 'latex').tree;

test('После импорта аргумент остаётся отдельным узлом и предупреждение называет его границы', () => {
  for (const [sample, pattern] of [
    [sum, /суммы/], [integral, /подынтегрального/], [sine, /аргумента функции/], [logarithm, /аргумента функции/],
  ]) {
    const input = readDocsEquation(sample, core);
    const draft = makeDraft(input.source, input.format, { tree:input.tree, warnings:input.warnings });
    assert.ok(draft.ready);
    assert.deepEqual(draft.tree, input.tree);
    assert.match(input.advisory, pattern);
    assert.equal([...draft.warnings, draft.advisory].filter(item => /отдельно/.test(item)).length, 1);
    assert.match(draft.warnings.join(' '), /структура/);
    assert.ok([...draft.warnings, draft.advisory].includes(input.advisory));
    const [sign, next] = input.tree.children;
    assert.deepEqual(sign.body, { type:'row', children:[] });
    assert.ok(next, 'Соседняя часть не должна исчезнуть');
    const sent = prepare(input.tree, 'omml');
    assert.deepEqual(core.parseFormula(sent.text, 'omml').tree, input.tree);
    assert.match(prepare(input.tree, 'docs').advisory, pattern);
  }
  const [name, argument] = readDocsEquation(logarithm, core).tree.children;
  assert.equal(name.name.base.value, 'log');
  assert.equal(name.name.sub.value, '3');
  assert.equal(argument.value, 'w');
  for (const command of ['\\sin', '\\cos']) {
    const simple = decodeCommands('\x1a\x1fw\x1e', new Map([[1,command]]));
    const draft = makeDraft('w', 'latex', { tree:simple });
    assert.ok(draft.ready);
    assert.match(draft.advisory, /аргумента функции/);
  }
});

test('При копировании в Docs отдельная подсказка не требует подтверждения и не меняет дерево', () => {
  for (const [source, pattern] of [
    ['\\sum_{k=2}^m k^3', /суммы/], ['\\sum_{v=4}x', /суммы/], ['\\sum^w q', /суммы/], ['\\sum_{c=}^p c', /суммы/],
    ['\\sum z', /суммы/], ['\\prod_{v=2}^m v', /произведения/], ['\\int_1^4 z^3\\,dz', /подынтегрального/],
    ['\\oint_H y\\,du', /подынтегрального/], ['\\sin(\\alpha)=\\frac{u}{v}', /аргумента функции/],
    ['\\sin r', /аргумента функции/], ['\\log_3 w', /аргумента функции/],
    ['\\frac{t}{\\sin y}', /аргумента функции/],
  ]) {
    const tree = parse(source);
    const original = structuredClone(tree);
    const out = prepare(tree, 'docs');
    assert.match(out.advisory, pattern);
    assert.match(out.hint, /сверьте границы/);
    assert.match(out.hint, pattern);
    assert.equal(prepareCopy(makeDraft(source, 'latex'), 'docs').advisory, out.advisory);
    assert.deepEqual(out.warnings, []);
    assert.deepEqual(tree, original);
    assert.deepEqual(parse(out.text), original);
    assert.equal(prepare(tree, 'latex').advisory, undefined);
  }
  const nested = prepare(parse('\\frac{\\int_a^b\\cos x\\,dx}{\\sum_1^n k}'), 'docs');
  assert.match(nested.advisory, /суммы.*подынтегрального.*аргумента функции/);
  assert.deepEqual(nested.warnings, []);
});

test('Простые обозначения, служебный текст и соседние ячейки не становятся аргументами', () => {
  for (const source of ['\\frac{z+3}{t}', 'r^7', '\\alpha+\\pi', '2\\ast v', '\\text{sin}', 'q_4', '\\sum', '\\sin']) {
    assert.equal(prepare(parse(source), 'docs').advisory, undefined, source);
  }
  const bare = parse('\\sum');
  const unrelated = { type:'matrix', layout:'matrix', rows:[[bare, parse('x')]] };
  assert.equal(argumentAdvice(unrelated), null);
  assert.equal(argumentAdvice({ type:'row', children:[bare, {type:'text',value:'\u200B '}] }), null);
  assert.deepEqual(readDocsEquation(fraction, core).warnings, []);
});

test('Риски оформления, недоступных команд и пустых строк не затираются подсказкой', () => {
  const restored = readDocsEquation(styledFunction, core);
  assert.match(restored.warnings.join(' '), /жирное/);
  assert.match(restored.advisory, /аргумента функции/);
  const styled = prepare(parse('\\mathbf{\\sin q}'), 'docs');
  assert.match(styled.advisory, /аргумента функции/);
  assert.match(styled.warnings.join(' '), /жирное/);
  const stacked = makeDraft('\\sum_{\\substack{p=1\\\\q=3}}^m y', 'latex');
  const out = prepareCopy(stacked, 'docs', prepare);
  assert.ok(out.warnings.length > 0);
  assert.match(out.advisory, /суммы/);
  assert.equal(prepareCopy(stacked, 'latex', prepare).text.includes('\\substack{'), true);
  for (const source of ['\\sum_{j=2}^{m}', '\\sum_{}^m c', '\\sum_i^{} c',
    '\\sum_{\\substack{u\\\\}}^m h', '\\sum_{\\substack{\\\\v}}^n p']) {
    const draft = makeDraft(source, 'latex');
    assert.equal(draft.ready, false);
    assert.throws(() => prepareCopy(draft, 'docs', prepare));
  }
});
