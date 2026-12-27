import test from 'node:test';
import assert from 'node:assert/strict';
import { classify } from '../../study/outcome.js';

const complete = Object.freeze({
  state: 'completed', first: true, edited: true, preserved: true, editable: true, route: true,
  helpReceived: false, elapsedMs: 120000,
});

test('пробная разметка вымышленных наблюдений без выводов о людях', () => {
  for (const [changes, outcome, helpReceived, reviewTime] of [
    [{ editable: false }, 'partial', false, false],
    [{ elapsedMs: 86400000 }, 'success', false, true],
    [{ helpReceived: true }, 'success', true, false],
    [{ state: 'declined', edited: null }, 'declined', false, false],
    [{ state: 'unavailable' }, 'unavailable', null, null],
    [{ state: 'unavailable', helpReceived: true, elapsedMs: 86400000 }, 'unavailable', null, null],
    [{ state: 'completed', elapsedMs: 0 }, 'success', false, false],
    [{ first: false, edited: false }, 'failed', false, false],
    [{ edited: null }, 'unverified', false, false],
    [{ state: 'stuck', first: false, edited: null }, 'stopped', false, false],
    [{ state: 'technical', edited: null }, 'partial', false, false],
    [{ state: 'interrupted', first: null, edited: null }, 'stopped', false, false],
    [{ state: 'other' }, 'unverified', false, false],
    [{ helpReceived: null, elapsedMs: null }, 'success', null, null],
  ]) {
    const input = Object.freeze({ ...complete, ...changes });
    assert.deepEqual(classify(input), { outcome, helpReceived, reviewTime });
  }
});

test('ни один пропуск или явная потеря не даёт полный успех', () => {
  for (const field of ['first', 'edited', 'preserved', 'editable', 'route']) {
    const input = { ...complete };
    delete input[field];
    assert.equal(classify(input).outcome, 'unverified', field);
    assert.equal(classify({ ...input, [field]: false }).outcome, 'partial', field);
  }
  assert.equal(classify({ ...complete, elapsedMs: 86399999 }).reviewTime, false);
  assert.equal(classify({ ...complete, elapsedMs: -1 }).reviewTime, null);
  assert.equal(classify({ ...complete, helpReceived: 'false' }).helpReceived, null);
});
