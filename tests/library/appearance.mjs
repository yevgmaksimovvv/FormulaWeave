import assert from 'node:assert/strict';
import {parseFormula} from '../../src/core/index.js';

const blue = '[data-color="#245BBC"]';
const rgb = 'rgb(36, 91, 188)';
const face = name => '[data-variant="' + name + '"]';
const cases = [
  ['normal', 'p', '400', 'normal'],
  ['bold', 'b', '700', 'normal'],
  ['italic', 'i', '400', 'italic'],
  ['bold-italic', 'bi', '700', 'italic'],
];

async function glyphs(page) {
  return page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const root = document.querySelector('#editor').shadowRoot;
    const spans = [...root.querySelectorAll('.ML__base span[data-atom-id]')];
    return spans.filter(s => !s.childElementCount && s.innerText.trim() && !s.innerText.includes('\u200b')).map(s => {
      const css = getComputedStyle(s);
      return [s.innerText, css.fontWeight, css.fontStyle, css.color];
    });
  });
}

async function omml(ui) {
  const format = ui.find('#format');
  const previous = await format.inputValue();
  await format.selectOption('omml');
  const xml = await ui.source();
  await format.selectOption(previous);
  parseFormula(xml, 'omml');
  return xml;
}

async function checkAppearance(ui, variant, characters) {
  const [, style, weight, slant] = cases.find(([name]) => name === variant);
  for (const selector of [face(variant), blue]) {
    assert.equal(await ui.find(selector).getAttribute('aria-pressed'), 'true');
  }
  const visible = await glyphs(ui.page);
  assert.deepEqual(visible.map(([text]) => text).sort(), [...characters].sort());
  for (const [char, ...props] of visible) assert.deepEqual(props, [weight,slant,rgb], char);
  const xml = await omml(ui);
  const runs = [...xml.matchAll(/<m:r>(.*?)<\/m:r>/gs)].map(([, run]) => run);
  assert.equal(runs.length, characters.length);
  for (const run of runs) {
    assert.ok(run.includes('<m:sty m:val="' + style + '"/>'), run);
    assert.ok(run.includes('<w:color w:val="245BBC"/>'), run);
  }
  assert.deepEqual(runs.map(run => run.match(/<m:t>(.*?)<\/m:t>/s)[1]).sort(), [...characters].sort());
}

async function keyboardHistory(ui) {
  const {page, click, press, find} = ui;
  for (const editor of ['#source', '#editor']) {
    if (await find('#clear').isEnabled()) await click('#clear');
    await find('#format').selectOption('latex');
    await find(editor).focus();
    await page.keyboard.type('x+2');
    const active = find(face('bold'));
    await active.focus();
    await press('Enter');
    assert.equal(await active.getAttribute('aria-pressed'), 'true');
    assert.equal(await ui.source(), '\\mathbf{x+2}');
    await press('Control+z');
    assert.equal(await ui.source(), 'x+2');
    assert.equal(await active.getAttribute('aria-pressed'), 'false');
    assert.ok(await find('#redo').isEnabled());
    assert.ok(await active.evaluate(el => el === document.activeElement));
    await press('Control+y');
    assert.equal(await ui.source(), '\\mathbf{x+2}');
    assert.ok(await find('.fw-reset').isEnabled());
    assert.equal(await active.getAttribute('aria-pressed'), 'true');
    await press('Control+z','Control+Shift+z');
    assert.equal(await ui.source(), '\\mathbf{x+2}');
  }
}

async function slowFailure(ui) {
  const {page, find} = ui;
  await ui.library();
  const locked = () => page.evaluate(() => [...document.querySelectorAll(
    '.fw-transfer button, .fw-search button, .fw-item .fw-more'
  )].map(button => button.disabled));
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    const block = new Promise(resolve => {window.finishImport = resolve;});
    File.prototype.arrayBuffer = async function() {
      window.reading = true;
      await block;
      File.prototype.arrayBuffer = read;
      return read.call(this);
    };
  });
  assert.ok((await locked()).every(disabled => !disabled));
  await ui.upload('{');
  await page.waitForFunction(() => window.reading);
  await find('.fw-query input').fill('дробь');
  assert.ok((await locked()).every(Boolean));
  await page.evaluate(() => window.finishImport());
  await ui.message(/Проверьте файл/);
  assert.ok((await locked()).every(disabled => !disabled));
  assert.equal(await find('.fw-query input').inputValue(), 'дробь');
  assert.equal(JSON.parse(await ui.download()).items.length, 2);
}

export async function appearanceChecks(ui) {
  const {page, find, click, set, press} = ui;
  await click('.fw-style-toggle');
  await keyboardHistory(ui);
  await click('#clear');
  const fraction = '\\frac{\\sqrt{x+1}}{y-2}';
  await set(fraction);
  await click(face('bold'));
  await click(blue);
  await ui.save('Исходная дробь');
  await ui.library();
  await ui.insert();
  await checkAppearance(ui, 'bold', 'x+1y−2');
  await press('Alt+1', 'End', 'ArrowLeft', 'Shift+ArrowLeft', '5');
  await checkAppearance(ui, 'bold', 'x+1y−5');
  assert.equal(await ui.source(), '\\textcolor[HTML]{245BBC}{\\mathbf{' + fraction.replace('2','5') + '}}');
  await press('Alt+1', 'Control+z');
  await checkAppearance(ui, 'bold', 'x+1y−2');
  await press('Alt+1', 'Control+y');
  await checkAppearance(ui, 'bold', 'x+1y−5');
  await ui.save('Изменённая дробь');
  await ui.library();
  const saved = JSON.parse(await ui.download()).items;
  assert.deepEqual(saved.map(item => [item.source, item.variant, item.color]), [
    [fraction.replace('2','5'), 'bold', '#245BBC'], [fraction, 'bold', '#245BBC'],
  ]);
  await ui.insert();
  await checkAppearance(ui, 'bold', 'x+1y−5');
  await ui.library();
  await find('.fw-insert').last().click();
  await checkAppearance(ui, 'bold', 'x+1y−2');
  await slowFailure(ui);
  await ui.edit();

  for (const [variant] of cases) {
    for (const original of ['x+2', 'x']) {
      await click('#clear');
      await find('#format').selectOption('latex');
      await set(original);
      await click(face(variant));
      await click(blue);
      await checkAppearance(ui, variant, original);
      await press('Alt+1', 'End', 'Shift+ArrowLeft', '5');
      const edited = original.slice(0, -1) + '5';
      await checkAppearance(ui, variant, edited);
      await click('.fw-reset');
      assert.equal(await ui.source(), edited);
      assert.doesNotMatch(await omml(ui), /w:color|m:sty/);
    }
  }

  await set('\\alpha+\\Gamma+z_1^2');
  await click(face('bold-italic'));
  await click(blue);
  await checkAppearance(ui, 'bold-italic', 'α+Γ+z12');
  await find('#target').selectOption('omml');
  await press('Alt+1','Home','Shift+ArrowRight');
  await click('#copyAs');
  // The verifier can prove the run's OMML properties. Check the actual
  // payload, then ensure the less reliable Word clipboard path still warns.
  const writes = await page.evaluate(() => navigator.clipboard.writes);
  assert.equal(writes.length, 1);
  assert.ok(await find('#dialog').isHidden());
  const [part] = writes;
  assert.match(part, /<m:sty m:val="bi"\/>/);
  assert.match(part, /<w:color w:val="245BBC"\/>/);
  assert.equal((part.match(/<m:t>/g) ?? []).length, 1);
  assert.equal(parseFormula(part, 'omml').tree.body.value, 'α');
  await find('#target').selectOption('word');
  await press('Alt+1','Home','Shift+ArrowRight');
  await click('#copyAs');
  await find('#dialog[open]').waitFor();
  assert.match(await find('#dialogBody').innerText(), /Word может заменить жирное начертание/);
  const inline = await find('#dialog textarea').inputValue();
  assert.match(inline, /mathcolor="#245BBC".*mathvariant="bold-italic"/);
  assert.equal(parseFormula(inline, 'mathml').tree.body.body.value, 'α');
  assert.deepEqual(await page.evaluate(() => navigator.clipboard.writes), writes);
  await press('Escape');

  // Raw input, including a deliberate style change, is authoritative.
  await find('#format').selectOption('latex');
  const userText = '  \\textcolor[HTML]{AA4422}{\\mathbf{r+7}}  ';
  await set(userText);
  assert.equal(await ui.source(), userText);
  assert.equal(await find('.fw-appearance [aria-pressed=true]').count(), 0);
  assert.match(await omml(ui), /w:val="AA4422"/);
  await set('\\mathbf{a}+\\boldsymbol{b}+\\mathit{2}');
  await click(blue);
  await press('Alt+1','End','Shift+ArrowLeft','5');
  const mixed = await omml(ui);
  assert.deepEqual([...mixed.matchAll(/<m:sty m:val="(.*?)"\/>/g)].map(([,value]) => value), ['b','bi','i']);
  await click('.fw-reset');
  assert.doesNotMatch(await omml(ui), /w:color/);
  const original = '<math><mi>AB</mi><mo>+</mo><mi>x</mi></math>';
  await click('#clear');
  await find('#format').selectOption('mathml');
  await set(original);
  await press('Alt+1','End');
  await page.keyboard.type('+1');
  assert.ok(await find('#restore').isVisible());
  await click(face('bold'));
  await click('.fw-reset');
  assert.ok(await find('#restore').isVisible());
  await click('#restore');
  assert.equal(await ui.source(), original);
  console.log('Глифы и OMML после правок, выбор фрагмента, клавиатура, исходник и медленный импорт OK');
}
