import assert from 'node:assert/strict';
import { parseFormula } from '../../src/core/index.js';
import { fromField } from '../../src/ui/appearance.js';

const tex = String.raw;
const units = tex`x=2\,\text{м/с}`;
const fraction = tex`\frac{a}{b}`;

// Compare the actual rendered math, the editable source and the next keystroke.
// mode alone can say "math" when the entire field contains a literal command.
export async function textMode(page, shot = async () => {}) {
  const field = page.locator('#editor');
  const source = page.locator('#source');
  const format = page.locator('#format');
  const press = async (...keys) => {
    for (const key of keys) await page.keyboard.press(key);
  };
  const render = () => field.evaluate(f => ({
    latex:f.getValue('latex'), mathML:f.getValue('math-ml'), mode:f.mode,
  }));
  const fill = value => source.fill(value);
  const formula = value => parseFormula(value,'latex').tree;
  const assertSource = async expected => {
    assert.equal(await source.inputValue(), expected);
    const visual=fromField((await render()).latex);
    assert.deepEqual(parseFormula(visual,'mathlive').tree,formula(expected));
  };
  async function checkFraction(extra = '') {
    const current = await render();
    assert.equal(current.mode, 'math');
    assert.equal(current.latex, fraction + extra);
    assert.match(current.mathML, /<mfrac><mi>a<\/mi><mi>b<\/mi><\/mfrac>/);
    assert.doesNotMatch(current.mathML, /<mtext/);
    if (extra === '+z') assert.match(current.mathML, /<mo>\+<\/mo><mi>z<\/mi>/);
    await assertSource(fraction + extra);
    assert.ok(await page.locator('#copy').isEnabled());
  }

  async function replaceAndEdit() {
    await fill(fraction);
    assert.ok(await source.evaluate(el => document.activeElement===el));
    await checkFraction();
    await press('Control+Enter','End');
    await page.keyboard.type('+z');
    await checkFraction('+z');
    await press('Control+z');
    await checkFraction('+');
    await press('Control+z');
    await checkFraction();
    await press('Control+y','Control+y');
    await checkFraction('+z');
  }

  await format.selectOption('latex');
  await fill(tex`\frac{x}{y}`);
  await fill(units);
  assert.match((await render()).mathML, /<mtext[^>]*>м\/с<\/mtext>/);
  await shot('units');
  await replaceAndEdit();
  await field.locator('.ML__frac-line').first().waitFor({state:'visible'});
  await shot('fraction-after-units');

  // Do not reload the page between formulas. Repeated replacements used to
  // put every subsequent formula into the first expression's text run.
  const inputs = [
    tex`2\,\text{см}`, tex`\text{ABC}`, tex`\text{a+b}`, tex`\text{z}+y`,
    tex`2\,\mathrm{cm}`, tex`\frac{a}{\text{сек}}`, tex`\sqrt{\text{T}}`,
    tex`\operatorname{trial}(x)`, tex`\mathbf{v}`, tex`\color{red}{x}`,
    'R_i^2', tex`\text{sin}\,`, tex`\text{abc}^{x}`,
    tex`\begin{matrix}p&2\\y&\text{tag}\end{matrix}`, tex`\text{a b}`,
    tex`\notacommand`, tex`\text{сила }F=ma`, tex`\mathrm{T}\text{, с}`,
    tex`2+\text{ед.}`, tex`X=3\,\text{м}\,`,
  ];
  for (const item of inputs) {
    await fill(item);
    await assertSource(item);
    assert.ok(await page.locator('#copy').isEnabled(),item);
    await fill(fraction);
    await checkFraction();
  }
  await press('Control+Enter','End');
  await page.keyboard.type('+z');
  await checkFraction('+z');

  // An actual text cursor has its own typing mode. It is independent of
  // the parser used for setValue. Keep editing and selecting text possible.
  await fill(tex`\text{abc}`);
  await press('Control+Enter','End','ArrowLeft');
  assert.equal((await render()).mode,'text');
  await page.keyboard.type('X');
  await assertSource(tex`\text{abXc}`);
  await press('Control+z');
  await assertSource(tex`\text{abc}`);
  await press('Control+y');
  await assertSource(tex`\text{abXc}`);
  await press('Shift+ArrowLeft','Shift+ArrowLeft');
  await page.getByRole('button',{name:'Корень',exact:true}).click();
  await assertSource(tex`\text{a}\sqrt{\text{bX}}\text{c}`);

  await fill(units);
  await press('Control+Enter','End','ArrowLeft');
  assert.equal((await render()).mode,'text');
  await page.getByRole('button',{name:'Дробь',exact:true}).click();
  await press('x','Tab','y');
  await assertSource(tex`x=2\,\text{м/}\frac{x}{y}\text{с}`);

  for (const invalid of ['',tex`\frac{`,tex`\input{sample}`]) {
    await fill(units);
    await press('Control+Enter','End','ArrowLeft','Shift+ArrowLeft');
    assert.equal((await render()).mode,'text');
    await press('Alt+2');
    if (invalid) {
      await fill(invalid);
      assert.ok(await page.locator('#copy').isDisabled());
      assert.equal((await render()).latex,'');
    }
    await replaceAndEdit();
  }

  // A fresh expression must not complete an inline shortcut (xx → ×)
  // that started in the previous one. No navigation key between the two.
  await fill(tex`\frac{\placeholder{}}{y}`);
  await press('Control+Enter','x');
  await assertSource(tex`\frac{x}{y}`);
  await fill(tex`\text{abc}`);
  await press('Control+Enter','x');
  await assertSource(tex`\text{abc}x`);
  await page.locator('#clear').click();
  await press('x');
  await assertSource('x');

  const symbols=tex`\text{A+B! \#1: 20\% \& 5\$ \_ \{a\}}`;
  await fill(symbols);
  await press('Control+Enter','End');
  await page.keyboard.type('+z');
  await assertSource(symbols+'+z');
  await press('Control+z','Control+y');
  await assertSource(symbols+'+z');
  assert.match((await render()).mathML, /A\+B! #1: 20% &amp; 5\$ _ \{a\}/);

  // Unknown commands stay inert, alongside their source and warning.
  await fill(tex`\notacommand`);
  assert.match(await page.locator('#warning').innerText(),/Неизвестная команда/);
  assert.match((await render()).latex,/^\\text\{\\textbackslash\{\}notacommand\}/);
  await replaceAndEdit();

  // Exercise an actual saved template in this isolated browser context.
  await fill(units);
  await press('Home','Shift+End');
  await page.locator('.fw-save').click();
  await page.locator('.fw-name input').fill('Отмена');
  await press('Escape');
  await page.locator('.fw-dialog').waitFor({state:'hidden'});
  assert.deepEqual(await source.evaluate(el=>[document.activeElement.id,el.selectionStart,el.selectionEnd]),
    ['source',0,units.length]);
  await page.locator('.fw-save').click();
  await page.locator('.fw-name input').fill('Скорость в метрах');
  await press('Enter');
  await page.locator('.fw-dialog').waitFor({state:'hidden'});
  await fill(fraction);
  await page.locator('[aria-controls="library"]').click();
  await page.locator('.fw-item').filter({hasText:'Скорость в метрах'}).locator('.fw-insert').click();
  await assertSource(units);
  assert.equal((await render()).latex,units);
  await press('Control+z');
  await checkFraction();
  await press('Control+y');
  await assertSource(units);
  await press('Alt+1','End','ArrowLeft','Alt+2');
  await replaceAndEdit();
  await shot('after-text-template');

  await fill(tex`\notacommand`);
  await press('Control+Enter','End');
  await page.keyboard.type('+z');
  await assertSource(tex`\text{\textbackslash{}notacommand}+z`);
  await press('Control+z','Control+z');
  await assertSource(tex`\notacommand`);
  await press('Control+y','Control+y');
  await assertSource(tex`\text{\textbackslash{}notacommand}+z`);
  assert.match(await page.locator('#warning').innerText(),/Неизвестная команда/);
}
