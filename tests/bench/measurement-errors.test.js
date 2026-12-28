import assert from 'node:assert/strict';
import test from 'node:test';
import { failureCode } from '../../bench/baseline-web.mjs';

test('Сбой измерения памяти сохраняет этап и причину без вывода команды', () => {
  const timeout = { code:'ETIMEDOUT', status:1, message:'private' };
  assert.equal(failureCode('memory-counter', timeout), 'memory-counter:timeout');
  assert.equal(failureCode('memory-counter', { status:1 }), 'memory-counter:exit-1');
  assert.equal(failureCode('memory-counter', { code:'EACCES' }), 'memory-counter:EACCES');
  assert.equal(failureCode('memory-counter', { code:'private', message:'private' }), 'memory-counter:failed');
  assert.equal(failureCode('memory-value', {}), 'memory-value:failed');
  assert.equal(failureCode('memory-renderer', { code:'ERR_ASSERTION' }), 'memory-renderer:failed');
  assert.equal(failureCode('save', { name:'TimeoutError' }), 'save:timeout');
  assert.equal(failureCode('save', { status:1 }), 'save:failed');
});
