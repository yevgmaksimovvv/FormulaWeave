import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {openDocx} from '../../src/docx/index.js';
import {parseFormula} from '../../src/core/index.js';
import {fraction, row, style, symbol} from '../../src/core/tree.js';

export async function libraryDocx(ui) {
  const {page, find, click, press} = ui;
  const source = '  \\frac{a+b}{c}  ';
  const styled = '\\textcolor[HTML]{245BBC}{\\mathbf{' + source.trim() + '}}';
  const blue = '[data-color="#245BBC"]';
  const doc = () => click('#navigation [aria-controls="docx"]');
  await find('#format').selectOption('latex');
  await ui.set(source);
  await click('.fw-style-toggle');
  await click('[data-variant=bold]');
  await click(blue);
  assert.equal(await ui.source(), styled);
  await ui.save('Синяя дробь');
  await click('#clear');
  await ui.set('q+7');
  await ui.library();
  await ui.insert();
  assert.equal(await ui.source(), styled);

  await doc();
  await click('#dw-single');
  assert.equal(await find('#dw-confirm').innerText(), 'Сохранить DOCX');
  const preview = find('#dw-dialog-body math');
  assert.deepEqual(await preview.locator('mi,mo').evaluateAll(nodes =>
    nodes.map(node => getComputedStyle(node).color)), Array(4).fill('rgb(36, 91, 188)'));
  await ui.audit('library-docx');
  const pending = page.waitForEvent('download');
  await click('#dw-confirm');
  const file = await pending;
  assert.equal(file.suggestedFilename(), 'Формула.docx');
  const reopened = openDocx(await readFile(await file.path()));
  assert.equal(reopened.objects.length, 1);
  const {omml} = reopened.objects[0];
  const styledSymbol = text => style(symbol(text), 'bold', '#245BBC');
  const expected = fraction(row(['a','+','b'].map(styledSymbol)), styledSymbol('c'));
  assert.deepEqual(parseFormula(omml, 'omml').tree, expected);
  assert.equal((omml.match(/<w:color w:val="245BBC"\/>/g) ?? []).length, 4);
  assert.equal((omml.match(/<m:sty m:val="b"\/>/g) ?? []).length, 4);

  await ui.edit();
  assert.equal(await ui.source(), styled);
  await press('Alt+1', 'Control+z');
  assert.equal(await ui.source(), 'q+7');
  await press('Control+y');
  assert.equal(await ui.source(), styled);
  await click('.fw-reset');
  assert.equal(await ui.source(), source);
  await press('Alt+1', 'Control+z');
  assert.equal(await ui.source(), styled);

  // A copied template has no right to replace an open document's equation.
  // Undo must bring back the exact linked draft and its return command.
  await doc();
  await click('#dw-demo');
  await find('.dw-edit').first().click();
  await find('#dw-return').waitFor();
  const linked = await ui.source();
  await ui.library();
  await ui.insert();
  await ui.confirm();
  assert.equal(await ui.source(), styled);
  assert.ok(await find('#dw-return').isHidden());
  await press('Alt+1', 'Control+z');
  assert.equal(await ui.source(), linked);
  assert.ok(await find('#dw-return').isVisible());
  await click('#dw-return');
  assert.ok(await find('#dw-document').isVisible());
  assert.ok(await find('#dw-undo').isDisabled());
  assert.ok(await find('#dw-dialog').isHidden());
  await ui.library();
  assert.deepEqual(JSON.parse(await ui.download()).items, [
    {name:'Синяя дробь', source, format:'latex', variant:'bold', color:'#245BBC'},
  ]);
  console.log('Из библиотеки в DOCX, проверка четырёх знаков, отмена и возврат к связанной формуле OK');
}
