import assert from 'node:assert/strict';

async function painted(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function start(ui) {
  if (await ui.find('#clear').isEnabled()) await ui.click('#clear');
  await ui.find('#format').selectOption('auto');
  await ui.press('Alt+1');
  await ui.page.keyboard.type('b+4');
  assert.equal(await ui.source(), 'b+4');
}

async function saveAndReturn(ui, mode, name) {
  const {page, find, click, press} = ui;
  await click('.fw-save');
  await find('.fw-name input').waitFor();
  await page.keyboard.type(name);
  if (mode === 'enter') await press('Enter');
  else if (mode === 'escape') await press('Escape');
  else await click({
    save:'.fw-dialog-actions .primary', cancel:'.fw-dialog-actions button:first-child',
    close:'.fw-dialog header button',
  }[mode]);
  await find('.fw-dialog').waitFor({state:'hidden'});
  await painted(page);
}

async function typeAfterReturn(ui, mode) {
  const {page, find, press} = ui;
  assert.ok(await find('#editor').evaluate(f => f.shadowRoot.activeElement?.isContentEditable), mode);
  // A focused sink alone is not proof of working input. After the regression
  // Backspace still worked but subsequent printable keys emitted no beforeinput.
  await page.evaluate(() => {
    window.typed = [];
    const sink = document.getElementById('editor').shadowRoot.querySelector('[part~=keyboard-sink]');
    sink.addEventListener('beforeinput', e => {
      if (e.inputType === 'insertText') window.typed.push(e.data);
    }, {capture:true, once:true});
  });
  await press('Backspace', '8');
  assert.equal(await ui.source(), 'b+8', mode);
  assert.deepEqual(await page.evaluate(() => window.typed), ['8'], mode);
}

async function stableTools(ui) {
  const {page, find, click, set, press} = ui;
  for (const [width, height] of [[1440,900],[1366,768],[640,480],[320,640]]) {
    await page.setViewportSize({width,height});
    await click('#clear');
    await find('#format').selectOption('latex');
    await set('\\frac{\\sqrt{b+4}}{c-9}');
    await press('Alt+1');
    await page.evaluate(() => window.scrollTo(0,0));
    const toggle = find('.fw-style-toggle');
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    await painted(page);
    const top = async () => (await find('.fw-appearance').boundingBox()).y;
    const initial = await top();
    for (const command of ['[data-color="#245BBC"]','[data-variant=bold]']) {
      await click(command);
      await painted(page);
      assert.equal(await top(), initial, 'Кнопки сместились при ширине ' + width);
      assert.equal(await find(command).getAttribute('aria-pressed'), 'true');
    }
    assert.ok(await find('#warning').isVisible());
  }
}

export async function focusChecks(ui) {
  const {page, find, click, press} = ui;
  await page.setViewportSize({width:1440,height:900});
  for (const mode of ['enter','save','escape','cancel','close']) {
    await start(ui);
    await saveAndReturn(ui, mode, 'b-4-' + mode);
    await typeAfterReturn(ui, mode);
  }
  for (const mode of ['structure','guide','examples','shortcuts','Alt+4','library','palette']) {
    await start(ui);
    if (mode === 'library') {
      await ui.library();
      await ui.edit();
    } else if (mode === 'palette') {
      await press('Alt+3','ArrowRight','ArrowLeft');
    } else {
      if (mode === 'Alt+4') await press(mode);
      else await click('#' + mode);
      await find('#dialog[open]').waitFor();
      await press('Escape');
      await find('#dialog').waitFor({state:'hidden'});
    }
    if (!await find('#editor').evaluate(f => f === document.activeElement)) await press('Alt+1');
    await painted(page);
    await typeAfterReturn(ui, mode);
  }

  await click('#clear');
  await page.getByRole('button',{name:'Дробь',exact:true}).click();
  await page.getByRole('button',{name:'Корень',exact:true}).click();
  await press('b','NumpadAdd','4','Tab','c','-','7','Backspace','9');
  assert.equal(await ui.source(), '\\frac{\\sqrt{b+4}}{c-9}');
  const selection = () => find('#editor').evaluate(f => f.selection);
  const old = await selection();
  await saveAndReturn(ui, 'enter', 'c-9');
  assert.deepEqual(await selection(), old);
  const top = async () => (await find('#editor').boundingBox()).y;
  const before = await top();
  await press('Backspace');
  await painted(page);
  assert.match(await find('#warning').innerText(), /Проверьте знаменатель/);
  assert.match(await find('#status').innerText(), /Проверить/);
  assert.ok(await find('#copy').isEnabled());
  assert.equal(await top(), before);
  await press('8');
  await painted(page);
  assert.ok(await find('#warning').isHidden());
  assert.match(await find('#status').innerText(), /Готово/);
  assert.equal(await top(), before);
  await press('8','6','ArrowLeft','8');
  assert.equal(await ui.source(), '\\frac{\\sqrt{b+4}}{c-8886}');
  await press('Shift+ArrowLeft','Shift+ArrowLeft');
  const range = await selection();
  await saveAndReturn(ui, 'cancel', 'c-8886');
  assert.deepEqual(await selection(), range);
  await press('2');
  assert.equal(await ui.source(), '\\frac{\\sqrt{b+4}}{c-826}');

  await press('Alt+2','Home','Shift+End');
  const selected = () => find('#source').evaluate(el => [document.activeElement.id, el.selectionStart, el.selectionEnd]);
  const original = await selected();
  assert.ok(original[2] > original[1]);
  await saveAndReturn(ui, 'escape', 'source');
  assert.deepEqual(await selected(), original);
  await page.keyboard.type('x+7');
  assert.equal(await ui.source(), 'x+7');
  await stableTools(ui);
  console.log('Ввод и выделение после диалогов, смены разделов и оформления OK');
}
