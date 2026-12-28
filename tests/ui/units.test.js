import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import { row, script, symbol, text } from '../../src/core/tree.js';
import { unitTree } from '../../src/session/units.js';

test('Единица требует команды, степень относится только к последнему сомножителю', () => {
  assert.deepEqual(parseFormula('m').tree, symbol('m'));
  const minusTwo = row([symbol('−'), symbol('2')]);
  const cases = [
    ['m', text('m')], ['м/с', text('м/с')], ['°C', text('°C')], ['°С', text('°С')],
    ['\u2009°C', text('\u2009°C')], ['кг м/с', text('кг м/с')],
    ['м/с²', row([text('м/'), script(text('с'), null, symbol('2'))])],
    ['kg·m·s⁻²', row([text('kg·m·'), script(text('s'), null, minusTwo)])],
  ];
  for (const [input, expected] of cases) {
    const unit = unitTree(input);
    assert.deepEqual(unit, expected, input);
    for (const format of ['latex', 'mathml', 'omml']) {
      const output = serializeFormula(unit, format);
      assert.deepEqual(parseFormula(output.text, format).tree, expected, input + ' ' + format);
      if (format === 'omml') assert.match(output.text, /<m:nor\/>/);
    }
  }
});

test('Единица не принимает формулу, команду или оборванную степень', () => {
  for (const value of ['', '\u2009', 'm\ns', 'x+y', '\\alpha', 'm^', 'm⁻', 'm^2^3', 'm'.repeat(129)]) {
    assert.throws(() => unitTree(value), JSON.stringify(value));
  }
});
