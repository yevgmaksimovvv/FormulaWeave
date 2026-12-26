import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFormula } from '../../src/core/index.js';
import { builtIn, matches, schedule } from '../../study/tasks.js';

test('each method sees both variants in both positions across the four orders', () => {
  for (const other of ['mathlive', 'word', 'docs', 'other']) {
    const plans = [1, 2, 3, 4].map(number => schedule(number, other));
    for (const plan of plans) {
      assert.deepEqual(plan.map(t => t.method).sort(), ['formulaweave', other].sort());
      assert.deepEqual(plan.map(t => t.variant).sort(), ['A', 'B']);
    }
    for (const index of [0, 1]) {
      assert.equal(new Set(plans.map(plan => JSON.stringify(plan[index]))).size, 4);
    }
    assert.equal(builtIn(other), other === 'mathlive');
  }
  assert.ok(builtIn('formulaweave'));
});

test('grade the positions of fraction, root, operands and changed digit', () => {
  const draft = source => ({ ...parseFormula(source), ready: true });
  assert.equal(matches(draft('sqrt(a+3)/(b-4)'), 'A'), true);
  assert.equal(matches(draft('√(a+3)/(b−6)'), 'A', true), true);
  assert.equal(matches(draft('\\frac{\\sqrt{m+2}}{n-5}'), 'B'), true);
  assert.equal(matches(draft('sqrt(m+2)/(n-7)'), 'B', true), true);
  for (const wrong of [
    'sqrt(a+3)/(b-4)', 'sqrt(a+3)/(b+6)', 'sqrt(a+3)/b-6', 'sqrt((a+3)/(b-6))',
    '(sqrt(a)+3)/(b-6)', 'sqrt(a+3)/(b-60)', 'sqrt(3+a)/(b-6)', 'sqrt(m+2)/(n-7)',
  ]) assert.equal(matches(draft(wrong), 'A', true), false, wrong);
  const original = draft('sqrt(a+3)/(b-4)');
  assert.equal(matches({ ...original, warnings: ['loss'] }, 'A'), false);
  assert.equal(matches({ ready: false }, 'A'), false);
  original.tree.bar = 'noBar';
  assert.equal(matches(original, 'A'), false);
});
