import assert from 'node:assert/strict';
import {parseFormula} from '../../src/core/index.js';

const tex=String.raw;
const latex=source=>parseFormula(source,'latex').tree;

export async function textRoundtrip(browser,browserPage) {
  const ui=await browserPage(browser,1170,860,1,false,null,'text-content');
  const {page,id,click,press,source,value,fill,writes,setTarget,shot,finish}=ui;
  const type=text=>page.keyboard.type(text);
  await id('format').selectOption('latex');
  await setTarget('mathml');
  const displayed=()=>id('editor').evaluate(field=>field.getValue('math-ml'));
  async function checkCopy(expected) {
    const n=(await writes()).length;
    await click('copyAs');
    const results=await writes();
    assert.equal(results.length,n+1,expected+' · '+await id('warning').innerText());
    assert.deepEqual(parseFormula(results.at(-1),'mathml').tree,latex(expected),expected);
  }
  async function editAndCheck(input) {
    await fill(input);
    await press('Control+Enter','End');
    await type('+z');
    const shown=await displayed();
    const edited=await source();
    assert.deepEqual(latex(edited),latex(input+'+z'));
    await checkCopy(input+'+z');
    await press('Alt+1','Control+z','Control+z');
    assert.equal(await source(),input);
    await press('Control+y','Control+y');
    assert.equal(await source(),edited);
    assert.equal(await displayed(),shown);
    await checkCopy(input+'+z');
    await press('Alt+1','End');
    await type('+q');
    await checkCopy(input+'+z+q');
  }

  for(const sign of ['°','€','£','•','…','ß']) {
    await editAndCheck(`\\text{A${sign}B}`);
    await editAndCheck(`\\text{A${sign} B}`);
  }
  for(const input of [
    tex`20\,\text{°C}`,tex`20\,\text{°С}`,tex`\text{30° C}`,
    tex`\text{«Straße»}`,tex`\text{A"B}`,tex`\text{A’B}`,tex`\text{№ 17}`,
    tex`\text{Площадь 12 мм², масса 5 кг}`,tex`\text{Величина→A, β + λ, ±2}`,
    tex`\text{A\textbackslash{}B}`,tex`\text{A^B~C}`,
    tex`\text{X: \{ok\}, \#1, 50\% \& 5\$, \_}`,
    tex`\text{<fw-test data=\{xyz\}>А\&Б</fw-test>}`,
    tex`\frac{\text{A€B}}{\text{A€ B}}`,tex`\sqrt[\text{A£B}]{\text{A£ B}}`,
    tex`1\mod 2+\text{A€B}`,tex`\overset{\text{A€B}}{\text{A€ B}}`,
  ]) await editAndCheck(input);
  assert.equal(await page.locator('fw-test,iframe,script:not([src])').count(),0);

  for(const input of [tex`2+\text{O’Connor}+x`,tex`2+\text{2  кг}+x`]) {
    await fill(input);
    await press('Control+Enter','End');
    await type('+7');
    await checkCopy(input+'+7');
    await press('Alt+1','Control+z','Control+z','Control+y','Control+y');
    await checkCopy(input+'+7');
  }

  // The text node changes even when MathLive emits identical LaTeX.
  await fill(tex`\text{A€B}`);
  await press('Control+Enter','End');
  await type('+z');
  const compact=await value();
  await press('ArrowLeft','ArrowLeft','ArrowLeft','Space');
  assert.equal(await value(),compact);
  await checkCopy(tex`\text{A€ B}+z`);
  await press('Alt+1','Control+z');
  await checkCopy(tex`\text{A€B}+z`);
  await press('Alt+1','Control+y');
  await checkCopy(tex`\text{A€ B}+z`);
  await press('Alt+1','Backspace');
  await checkCopy(tex`\text{A€B}+z`);
  await press('Alt+1','Home','Shift+ArrowRight','Shift+ArrowRight');
  await checkCopy(tex`\text{A€}`);
  await fill(tex`\text{A"B}`);
  await press('Control+Enter','End','ArrowLeft');
  await type('Q');
  await checkCopy(tex`\text{A"QB}`);
  await press('Alt+1','Home','Shift+ArrowRight','Shift+ArrowRight');
  await checkCopy(tex`\text{A"}`);

  for(const sample of ['A€B','A€ B','A°К','A° К','A"B','Straße']) {
    await fill('\\text{'+sample+'}');
    await press('Control+Enter','End');
    await type('+z');
    await press('Home',...Array(sample.length).fill('Shift+ArrowRight'));
    await ui.button('Корень');
    await checkCopy('\\sqrt{\\text{'+sample+'}}+z');
    await press('Alt+1','Control+z','Control+y');
    await checkCopy('\\sqrt{\\text{'+sample+'}}+z');
  }

  const saved=tex`20\,\text{°C}+\text{A€B}+\text{A€ B}+\text{«Straße» и "текст"}`;
  await fill(saved);
  await press('Control+Enter','End');
  await type('+z');
  await page.locator('.fw-save').click();
  await page.locator('.fw-name input').fill('Сохранность текста');
  await press('Enter');
  await page.locator('.fw-dialog').waitFor({state:'hidden'});
  await click('clear');
  await page.locator('[aria-controls="library"]').click();
  await page.locator('.fw-item').filter({hasText:'Сохранность текста'}).locator('.fw-insert').click();
  await shot('reopened');
  await checkCopy(saved+'+z');
  await press('Alt+1','End');
  await type('+m');
  await checkCopy(saved+'+z+m');

  // Unsupported \texttt and a lost typewriter wrapper both need an
  // explicit review. Undo/restore must still offer the unmodified source.
  for(const input of [tex`\texttt{A€B}`,tex`\mathtt{\text{A€B}}`]) {
    await click('clear');
    await id('format').selectOption('latex');
    await fill(input);
    await press('Control+Enter','End');
    await type('+z');
    const n=(await writes()).length;
    await click('copyAs');
    assert.ok(await id('dialog').isVisible(),input);
    assert.equal((await writes()).length,n);
    await press('Escape');
    await click('restore');
    assert.equal(await source(),input);
  }
  await finish();
}
