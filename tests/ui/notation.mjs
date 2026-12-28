import assert from 'node:assert/strict';
import { parseFormula } from '../../src/core/index.js';

const tex = String.raw;
const tree = (input, format = 'latex') => parseFormula(input, format).tree;

export async function notation(browser, browserPage) {
  const { page, id, press, click, source, value, fill, setTarget, writes, shot, finish } =
    await browserPage(browser, 1140, 820, 1, false, null, 'notation');
  const field = id('editor');
  await setTarget('mathml');

  async function check(expected) {
    const target = tree(expected);
    assert.deepEqual(tree(await value(), 'mathlive'), target);
    assert.deepEqual(tree(await source()), target);
    assert.ok(await field.isEnabled());
    assert.deepEqual(await field.evaluate(f => f.errors), []);
    assert.ok(await id('copy').isEnabled(), expected);
  }

  async function replace(from, to) {
    await press('Alt+1');
    const selected = await field.evaluate((f, from) => {
      for (let i = 0; i < f.lastOffset; i++) {
        if (f.getValue([i, i + 1], 'latex') !== from) continue;
        f.selection = { ranges: [[i, i + 1]], direction: 'forward' };
        return f.getValue(f.selection, 'latex');
      }
    }, from);
    assert.equal(selected, from);
    await press(to);
  }

  await fill(tex`T=-14\degree\mathrm{C}`);
  await replace('4', '5');
  await check(tex`T=-15°\mathrm{C}`);
  assert.equal(await source(), tex`T=-15°\mathrm{C}`);
  assert.match(await id('formulaDescription').textContent(), /знак градуса/);

  await fill(tex`f\dprime v`);
  await replace('v', 't');
  await check(tex`f^{\dprime}t`);
  assert.equal(await value(), tex`f^{\doubleprime}t`);
  // Both letters stay on one baseline. The double prime belongs to the first.
  await page.waitForFunction(() => {
    const root = document.querySelector('#editor').shadowRoot;
    const leaves = [...root.querySelectorAll('.ML__base *')].filter(n => !n.children.length);
    const box = text => leaves.find(n => n.textContent === text)?.getBoundingClientRect();
    const f = box('f'), prime = box('″'), t = box('t');
    return f && t && prime && prime.y < f.y && f.x < prime.x && prime.x < t.x && Math.abs(f.y - t.y) < 2;
  });
  assert.match(await id('formulaDescription').textContent(), /Верхний индекс.*двойной штрих.*Конец верхнего индекса.*t/);
  await shot('prime');
  await press('Control+z');
  assert.equal(await source(), tex`f\dprime v`);
  await press('Control+y');
  await check(tex`f^{\dprime}t`);

  await fill(tex`p\bmod n=z`);
  await replace('n', 'k');
  await check(tex`p\bmod k=z`);
  await page.waitForFunction(() => [...document.querySelector('#editor').shadowRoot.querySelectorAll('.ML__base .ML__cmr')]
    .map(n => n.textContent).join('').includes('mod'));
  assert.match(await id('formulaDescription').textContent(), /по модулю/);
  await click('copyAs');
  const mathml = (await writes()).at(-1);
  assert.match(mathml, /<mi>p<\/mi><mo>mod<\/mo><mi>k<\/mi>/);
  assert.deepEqual(tree(mathml, 'mathml'), tree(tex`p\bmod k=z`));
  await setTarget('omml');
  await click('copyAs');
  assert.match(await id('dialogBody').innerText(), /mod/);
  assert.deepEqual(tree(await page.locator('#dialog textarea').inputValue(), 'omml'), tree(tex`p\bmod k=z`));
  await press('Escape');
  await setTarget('mathml');

  for (const [typed, expected] of [['75deg', '75°'], ["f''(t)", tex`f^{\dprime}(t)`], ['23mod5', tex`23\bmod 5`]]) {
    await click('clear');
    await press('Alt+1');
    await page.keyboard.type(typed);
    await check(expected);
    assert.doesNotMatch(await source(), /\\(?:doubleprime|degree)\b/);
    await click('copyAs');
    assert.deepEqual(tree((await writes()).at(-1), 'mathml'), tree(expected));
  }
  await finish();
}
