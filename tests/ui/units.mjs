import assert from 'node:assert/strict';
import { parseFormula } from '../../src/core/index.js';

export async function units(browser, browserPage) {
  const { id, fill, source, click, press, shot, finish } =
    await browserPage(browser, 1140, 820, 1, false, null, 'units');
  const tree = value => parseFormula(value, 'latex').tree;
  await id('format').selectOption('latex');
  async function open(left, selected = '') {
    await id('source').focus();
    await id('source').evaluate((el, range) => el.setSelectionRange(...range),
      [left.length, left.length + selected.length]);
    await click('unit');
    if (selected) assert.equal(await id('unitValue').inputValue(), selected);
  }
  async function apply(expected, original) {
    assert.ok(await id('unitPreview').isVisible());
    await click('applyUnit');
    assert.deepEqual(tree(await source()), tree(expected));
    await press('Control+z');
    assert.equal(await source(), original);
  }
  const left = 'm+2', right = '+\\mathbf{z}', original = left + 'm' + right;
  await fill(original);
  await open(left, 'm');
  await id('unitValue').fill('x+y');
  assert.ok(await id('applyUnit').isDisabled());
  assert.ok((await id('unitMessage').textContent()).trim());
  await press('Escape');
  assert.equal(await source(), original);
  await open(left, 'm');
  await apply(left + '\\text{m}' + right, original);
  await press('Control+y');
  assert.match(await id('editor').evaluate(f => f.getValue('math-ml')), /<mi[^>]*>m<\/mi>.*<mtext[^>]*>m<\/mtext>/s);
  await click('restore');
  assert.equal(await source(), original);

  const custom = '\u2009kg·m·s⁻²';
  await fill(left + custom + right);
  await open(left, custom);
  await shot('custom');
  await apply(left + '\\text{\u2009kg·m·}\\text{s}^{-2}' + right, left + custom + right);

  const before = 'x=2+z';
  await fill(before);
  for (const [value, expected] of [
    ['м/с', '\\text{м/с}'], ['м/с²', '\\text{м/}\\text{с}^2'],
    ['°C', '\\text{°C}'], ['°С', '\\text{°С}'],
    ['kg·m·s⁻²', '\\text{kg·m·}\\text{s}^{-2}'],
  ]) {
    await open('x=2');
    await id('unitPreset').selectOption(value);
    assert.equal(await id('unitValue').inputValue(), value);
    await apply('x=2' + expected + '+z', before);
  }
  await finish();
}
