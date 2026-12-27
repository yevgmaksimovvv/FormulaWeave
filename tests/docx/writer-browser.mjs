import assert from 'node:assert/strict';
import { parseFormula } from '../../src/core/index.js';
import { formulaDocx, openDocx } from '../../src/docx/index.js';
import { sample, xmlText } from './fixtures.js';

const tex = String.raw;
const matrix = tex`\begin{matrix}p&q\\&\end{matrix}`;
const expected = tex`\begin{matrix}p&q\\\text{}&\text{}\end{matrix}`;
const plain = tex`\frac{3}{k+1}`;
const read = input => parseFormula(input, 'latex').tree;
const file = input => Buffer.from(formulaDocx(read(input)));
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function open(ui, input) {
  await ui.nav('editor');
  await ui.page.locator('#format').selectOption('latex');
  await ui.page.locator('#source').fill(input);
  await ui.nav('docx');
  await ui.dw('single').press('Enter');
  await ui.dw('dialog').waitFor();
}

async function fromKeyboard(page, confirm) {
  const [item] = await Promise.all([page.waitForEvent('download'), confirm.press('Enter')]);
  const chunks = [];
  for await (const chunk of await item.createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function rapidDialogs(start) {
  let total = 0;
  // Chromium can suppress a burst of downloads in one tab. Keep the rapid
  // keyboard sequences intact and check every file in a fresh context per width.
  for (const width of [930, 320]) {
    const ui = await start(width, 810);
    const { page, dw, nav, click, upload, download, done } = ui;
    const checkbox = dw('dialog').getByRole('checkbox');
    let downloads = 0;
    page.on('download', () => downloads++);
    for (const source of [plain, matrix]) {
      await open(ui, source);
      for (const n of [1, 2, 4, 0]) {
        if (!await dw('dialog').isVisible()) await dw('single').press('Enter');
        await page.evaluate(async n => {
          const $ = id => document.getElementById('dw-' + id);
          for (let i = 0; i < n; i++) {
            const staleConfirm = $('confirm').onclick;
            const staleCancel = $('cancel').onclick;
            $('libreoffice')?.click();
            if (i % 2) $('dialog').close();
            else $('cancel').click();
            $('single').click();
            staleCancel(new MouseEvent('click'));
            await staleConfirm();
          }
        }, n);
        await settle(page);
        assert.ok(await dw('dialog').isVisible());
        assert.equal(await dw('dialog-body').locator('math').count(), 1);
        assert.equal(await checkbox.count(), source === matrix ? 1 : 0);
        const adapted = source === matrix && n % 2 === 0;
        if (source === matrix) {
          assert.equal(await checkbox.isChecked(), false);
          await page.keyboard.press('Space');
          assert.equal(await checkbox.isChecked(), true);
          await page.keyboard.press('Escape');
          assert.equal(await page.evaluate(() => document.activeElement.id), 'dw-single');
          await page.keyboard.press('Enter');
          await settle(page);
          assert.equal(await checkbox.isChecked(), false);
          if (adapted) await checkbox.press('Space');
        }
        const previous = downloads;
        const bytes = await fromKeyboard(page, dw('confirm'));
        assert.deepEqual(bytes, file(adapted ? expected : source));
        await dw('dialog').waitFor({ state: 'hidden' });
        assert.equal(downloads, previous + 1);
        assert.equal(await page.locator('#source').inputValue(), source);
      }
    }
    assert.equal(downloads, 8);
    total += downloads;
    const input = sample();
    await upload(input);
    await dw('document').waitFor();
    await ui.name('find').fill('x');
    await ui.name('replace').fill('t');
    await click('all');
    await click('apply');
    assert.equal(xmlText((await download()).bytes), xmlText(input).replace('x+1', 't+1'));
    await nav('editor');
    assert.equal(await page.locator('#source').inputValue(), matrix);
    await done(`LibreOffice — ${width} пикселей, 8 быстрых повторных открытий, Esc, старые команды и правка обычной копии`);
  }
  assert.equal(total, 16);
}

async function scopeAndSelection(start) {
  const ui = await start(1160, 840);
  const { page, dw, nav, click, download, done } = ui;
  for (const input of [
    tex`\begin{matrix}p&\text{}\\\text{ }&s\end{matrix}`,
    tex`\begin{matrix}p&q\\r&s\end{matrix}`, tex`\begin{gathered}x=2\\y=4\end{gathered}`,
  ]) {
    await open(ui, input);
    assert.equal(await dw('dialog').getByRole('checkbox').count(), 0);
    assert.deepEqual((await download('confirm')).bytes, file(input));
  }
  const nested = tex`\begin{matrix}\mathbf{h}&\begin{matrix}u&\\&v\end{matrix}\\&\text{ }\end{matrix}`;
  await open(ui, nested);
  assert.match(await dw('grid-size').innerText(), /2 матрицы.*2 × 2.*2 × 2.*3 пустые ячейки/);
  assert.equal(await dw('dialog').locator('.dw-blank-cell').count(), 3);
  await dw('libreoffice').check();
  await dw('libreoffice').uncheck();
  assert.deepEqual((await download('confirm')).bytes, file(nested));
  await click('single');
  await dw('libreoffice').check();
  const stored = await download('confirm');
  assert.equal(stored.name, 'Формула — LibreOffice.docx');
  const xml = xmlText(stored.bytes);
  assert.equal((xml.match(/<m:t><\/m:t>/g) ?? []).length, 3);
  assert.ok(xml.includes('<m:t xml:space="preserve"> </m:t>'));
  assert.ok(xml.includes('<m:sty m:val="b"'));
  await click('single');
  assert.deepEqual((await download('confirm')).bytes, file(nested));
  await nav('editor');
  assert.equal(await page.locator('#source').inputValue(), nested);
  await done('LibreOffice — без лишнего выбора, вложенные матрицы, авторский текст, оформление и сброс флажка');
}

async function picker(start) {
  const ui = await start(375, 800, 1, true);
  const { page, dw, click, upload, done } = ui;
  const state = () => page.evaluate(() => window.fileTest);
  const choose = dw('libreoffice');
  await open(ui, matrix);
  await choose.check();
  await page.evaluate(() => { window.fileTest.mode = 'cancel'; });
  await click('confirm');
  assert.equal((await state()).writes, 0);
  assert.ok(await choose.isChecked());
  assert.equal(await page.evaluate(() => document.activeElement.id), 'dw-confirm');
  await page.evaluate(() => {
    window.fileTest.mode = 'new';
    const original = window.showSaveFilePicker;
    window.showSaveFilePicker = async options => {
      const file = await original(options);
      await new Promise(resolve => { window.resumePicker = resolve; });
      return file;
    };
    const confirm = document.getElementById('dw-confirm');
    confirm.click();
    confirm.dispatchEvent(new MouseEvent('click'));
  });
  await page.waitForFunction(() => !!window.resumePicker);
  assert.equal((await state()).prompts.length, 2);
  assert.ok(await choose.isDisabled());
  await page.keyboard.press('Escape');
  assert.ok(await dw('dialog').isVisible());
  await page.evaluate(() => window.resumePicker());
  await dw('dialog').waitFor({ state: 'hidden' });
  assert.equal((await state()).writes, 1);
  assert.deepEqual(Buffer.from((await state()).bytes), file(expected));
  await click('single');
  assert.ok(!await choose.isChecked());
  await choose.check();
  await click('confirm');
  await upload(sample(), 'Новый.docx');
  await page.waitForFunction(() => document.getElementById('dw-name').textContent === 'Новый.docx');
  await page.evaluate(() => window.resumePicker());
  await dw('dialog-error').waitFor();
  assert.match(await dw('dialog-error').innerText(), /изменились/);
  assert.equal((await state()).writes, 1);
  await click('cancel');
  await click('single');
  await choose.check();
  await page.evaluate(() => {
    const source = document.getElementById('source');
    source.value = 'g+3';
    source.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('confirm');
  await dw('dialog-error').waitFor();
  assert.match(await dw('dialog-error').innerText(), /изменились/);
  assert.equal((await state()).prompts.length, 3);
  assert.equal((await state()).writes, 1);
  await click('cancel');

  // Даже если внешний код закрыл окно во время выбора файла, старое
  // подтверждение не может закрыть новое окно и записать его вариант.
  await open(ui, matrix);
  await choose.check();
  await click('confirm');
  await page.evaluate(() => {
    const resume = window.resumePicker;
    document.getElementById('dw-dialog').close();
    document.getElementById('dw-single').click();
    resume();
  });
  await settle(page);
  assert.ok(await choose.isVisible());
  assert.equal(await choose.isChecked(), false);
  assert.equal((await state()).writes, 1);
  assert.ok(await dw('dialog-error').isHidden());

  await page.evaluate(() => {
    window.showSaveFilePicker = async options => ({
      async getFile() { return new File([], options.suggestedName); },
      async createWritable() {
        return {
          async write() {
            const input = document.getElementById('source');
            input.value = 'b+7';
            input.dispatchEvent(new Event('input', { bubbles: true }));
          },
          async abort() { window.fileTest.aborted++; },
          async close() { window.fileTest.closed++; },
        };
      },
    });
  });
  await choose.check();
  await click('confirm');
  await dw('dialog-error').waitFor();
  assert.equal((await state()).aborted, 1);
  assert.equal((await state()).closed, 1);
  await done('LibreOffice — модель выбора файла, двойное нажатие, отмена и устаревшие цели');
}

async function viewports(start) {
  const ui = await start(375, 800, 2);
  const { page, dw, snapshot, done } = ui;
  await open(ui, matrix);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'dw-libreoffice');
  assert.equal(await dw('libreoffice').isChecked(), false);
  assert.match(await dw('grid-size').innerText(), /2 × 2.*2 пустые ячейки/);
  assert.match(await dw('dialog').locator('math').getAttribute('aria-label'), /Строка 2\. Столбец 1\. пусто\. Столбец 2\. пусто/);
  for (const [width, height, palette] of [
    [375, 800, 'normal'], [320, 680, 'normal'], [1250, 850, 'normal'],
    [320, 680, 'light'], [375, 800, 'dark'], [640, 390, 'normal'],
    [160, 340, 'normal'], [187, 400, 'normal'], [160, 340, 'dark'], [187, 400, 'light'],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ forcedColors: palette === 'normal' ? 'none' : 'active',
      colorScheme: palette === 'dark' ? 'dark' : 'light' });
    await settle(page);
    const sizes = await dw('dialog').evaluate(dialog => {
      const box = dialog.getBoundingClientRect();
      return [box.left >= 0, box.right <= innerWidth, box.top >= 0, box.bottom <= innerHeight,
        dialog.scrollWidth <= dialog.clientWidth + 1, document.documentElement.scrollWidth <= innerWidth + 1];
    });
    assert.ok(sizes.every(Boolean), JSON.stringify({ width, height, palette, sizes }));
    assert.equal(await dw('dialog').locator('.dw-blank-cell').count(), 2);
    if (palette !== 'normal') {
      const paletteMatches = await dw('dialog').evaluate(dialog => {
        const color = getComputedStyle(dialog).color;
        const cells = dialog.querySelectorAll('.dw-blank-cell');
        return matchMedia('(forced-colors:active)').matches && color !== getComputedStyle(dialog).backgroundColor &&
          [...cells].every(cell => getComputedStyle(cell).outlineColor === color && getComputedStyle(cell).outlineStyle === 'dashed');
      });
      assert.ok(paletteMatches, 'Пунктир и текст видны в принудительных цветах');
    }
    await snapshot(`matrix-${width}-${palette}`);
    await page.keyboard.press('Space');
    if (width <= 187) {
      for (const id of ['dw-cancel', 'dw-confirm']) {
        await page.keyboard.press('Tab');
        const usable = await page.evaluate(id => {
          const button = document.activeElement;
          const r = button.getBoundingClientRect(), dialog = button.closest('dialog').getBoundingClientRect();
          return button.id === id && r.left >= 0 && r.right <= innerWidth && r.top >= dialog.top && r.bottom <= dialog.bottom;
        }, id);
        assert.ok(usable, `${width}: ${id}`);
      }
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Shift+Tab');
      assert.ok(await dw('libreoffice').evaluate(el => el === document.activeElement && !el.disabled));
    }
  }
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'dw-cancel');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'dw-confirm');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'dw-single');
  await done('LibreOffice — клавиатура, описание матрицы, узкая панель, DPR 2 и принудительные цвета');
}

async function firstWidePreview(start) {
  const ui = await start(980, 795);
  const { page, dw, done } = ui;
  const cells = Array.from({ length: 20 }, (_, i) => i === 9 ? '' : String(i + 10));
  await open(ui, '\\begin{matrix}' + cells.join('&') + '\\end{matrix}');
  await dw('grid-scroll').waitFor();
  await settle(page);
  const preview = dw('dialog').locator('.dw-math');
  assert.match(await dw('grid-size').innerText(), /1 × 20/);
  assert.equal(await preview.getAttribute('aria-describedby'), 'dw-grid-scroll');
  assert.equal(await preview.getAttribute('tabindex'), '0');
  assert.ok(await dw('libreoffice').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await preview.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Escape');
  assert.ok(await dw('single').evaluate(el => el === document.activeElement));
  await done('LibreOffice — подсказка и фокус при первом открытии матрицы 1 × 20');
}

async function wideGrid(start) {
  const ui = await start(320, 680);
  const { page, dw, snapshot, download, done } = ui;
  const source = tex`\begin{matrix}p&q&r&s&t&u&v&w\\2&3&4&5&6&7&8&\end{matrix}`;
  await open(ui, source);
  await dw('grid-scroll').waitFor();
  assert.match(await dw('grid-size').innerText(), /2 × 8.*1 пустая ячейка/);
  assert.match(await dw('grid-help').innerText(), /пустую ячейку/);
  await page.keyboard.press('Shift+Tab');
  assert.ok(await page.evaluate(() => document.activeElement.classList.contains('dw-math')));
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('#dw-dialog .dw-math').scrollLeft > 0);
  for (const width of [160, 187, 320, 375, 1200]) {
    await page.setViewportSize({ width, height: 700 });
    await settle(page);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const clipped = await dw('dialog').locator('.dw-math').evaluate(el => el.scrollWidth > el.clientWidth + 1);
    assert.equal(await dw('grid-scroll').isVisible(), clipped);
    if (width === 320) await snapshot('matrix-wide');
  }
  await dw('libreoffice').check();
  const result = openDocx((await download('confirm')).bytes);
  const saved = parseFormula(result.objects[0].omml, 'omml').tree;
  assert.deepEqual(saved.rows[1][7], { type: 'text', value: '' });
  assert.equal(saved.rows[0][7].value, 'w');
  await done('LibreOffice — горизонтальная прокрутка большой сетки и одна пустая ячейка');
}

async function untouchedDocument(start) {
  const { page, dw, nav, click, upload, download, done } = await start(1080, 840);
  const original = file(matrix);
  await upload(original);
  await dw('document').waitFor();
  await page.locator('.dw-edit').first().click();
  const source = page.locator('#source');
  await source.waitFor();
  const before = await source.inputValue();
  const storage = () => page.evaluate(() => JSON.stringify(localStorage));
  const libraryBefore = await storage();
  await nav('docx');
  await click('single');
  await dw('libreoffice').check();
  assert.deepEqual((await download('confirm')).bytes, file(expected));
  assert.ok(await dw('undo').isDisabled());
  assert.deepEqual((await download()).bytes, original);
  await nav('editor');
  assert.equal(await source.inputValue(), before);
  assert.equal(await storage(), libraryBefore);
  await source.fill('v+3');
  await click('return');
  assert.equal(await dw('dialog-title').innerText(), 'Замена формулы');
  assert.equal(await dw('dialog').getByRole('checkbox').count(), 0);
  await click('cancel');
  await source.waitFor();
  assert.equal(await source.inputValue(), 'v+3');
  await done('LibreOffice — исходный файл, его история, черновик, привязка и локальная библиотека сохранены');
}

export async function writerBrowser(start) {
  await rapidDialogs(start);
  await scopeAndSelection(start);
  await picker(start);
  await viewports(start);
  await firstWidePreview(start);
  await wideGrid(start);
  await untouchedDocument(start);
}
