import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resultKinds, copyOutcome, fileOutcome, wordOutcome, docxOutcome,
  writerOutcome, mathOutcome, templateOutcome, imageOutcome,
} from '../../src/core/result.js';

test('Ожидаемый способ правки не подтверждает, что можно изменить формулу в документе', () => {
  assert.deepEqual(resultKinds, {
    equation: { kind: 'native-equation', edit: 'in-place' },
    object: { kind: 'source-object', edit: 'reopen-source' },
    text: { kind: 'text', edit: 'edit-text' },
    image: { kind: 'image', edit: 'replace-image' },
  });
  assert.ok(Object.isFrozen(resultKinds));
  for (const [outcome, expected, risk] of [
    [copyOutcome('word'), resultKinds.equation, 'plain-text'],
    [copyOutcome('docs'), resultKinds.equation, 'argument-scope'],
    [copyOutcome('omml'), resultKinds.text, 'requires-import'],
    [fileOutcome('mathml'), resultKinds.text, 'requires-import'],
    [templateOutcome, resultKinds.object, 'requires-source-editor'],
    [imageOutcome, resultKinds.image, 'no-source'],
    [wordOutcome, resultKinds.equation, 'normalization'],
    [docxOutcome, resultKinds.equation, 'normalization'],
    [writerOutcome, resultKinds.equation, 'matrix-grid'],
    [mathOutcome, resultKinds.equation, 'appearance'],
  ]) {
    assert.equal(outcome.receiver, null);
    assert.equal(outcome.expected, expected);
    assert.ok(outcome.risks.includes(risk));
    for (const value of [outcome, outcome.risks, outcome.expected]) assert.ok(Object.isFrozen(value));
  }
});

test('Вид результата, имя прототипа или массив не выбирают маршрут выдачи', () => {
  for (const target of ['image', 'source-object', 'text', 'native-equation', 'constructor', '__proto__', ['latex'], null]) {
    assert.throws(() => copyOutcome(target));
    assert.throws(() => fileOutcome(target));
  }
  assert.throws(() => fileOutcome('word'));
  assert.throws(() => { copyOutcome('word').receiver = { kind: 'native-equation' }; }, TypeError);
});
