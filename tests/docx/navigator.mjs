import assert from 'node:assert/strict';
import { openDocx } from '../../src/docx/index.js';
import { formula, p, run, sample } from './fixtures.js';

function documentBytes(moved) {
  const title = p('<w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>Расчёт</w:t></w:r>');
  const math = x => formula(run(x));
  const numbered = n => p(math(n === 1 ? 'x' : n === 13 ? 'y' : 'z') +
    '<w:fldSimple w:instr=" SEQ Formula "><w:r><w:t>' + n + '</w:t></w:r></w:fldSimple>');
  return sample(title + numbered(moved ? 13 : 1) +
    '<w:tbl><w:tr><w:tc>' + numbered(2) + '</w:tc></w:tr></w:tbl>' +
    title + Array.from({ length: 10 }, (_, i) => numbered(i + 3)).join('') + numbered(moved ? 1 : 13) +
    p('<w:ins>' + math('q') + '</w:ins>') +
    p('<w:r><w:drawing/><w:object><w:pict/></w:object></w:r>'), { related: [
      ['header', 'hdr', p(math('h'))],
      ['footnotes', 'footnotes', '<w:footnote w:id="7">' + p(math('f')) + '</w:footnote>'],
    ] });
}

// Word supplies only main-story formula rows and totals for other objects.
function wordRows(bytes) {
  const doc = openDocx(bytes);
  const rows = doc.objects.filter(o => o.story === 'main' && o.kind === 'formula').map(o => ({
    id: 'm' + o.ordinal, ordinal: o.ordinal, number: o.number, omml: o.omml, paragraph: o.paragraph,
    section: o.section, sectionId: 's' + doc.sections.find(s => s.id === o.sectionId).paragraph,
    table: o.table || 0, row: o.row || 0, column: o.column || 0, place: o.place,
    readOnly: o.readOnly, slots: [], display: false,
  }));
  rows.push({ ...rows.at(-1), id: 'm15', ordinal: 15, paragraph: 18, omml: null, readOnly: 'Скрытый фрагмент.' });
  return rows;
}

async function check(get, idle, load, word) {
  const rows = get('rows').locator(word ? '.wt-row' : '.dw-row');
  const current = rows.and(get('rows').locator('[aria-current=true]'));
  const nav = get('nav');
  const skips = get('skips');
  const chapter = get('filters').locator('[name=sectionId]');
  const total = word ? 14 : 16;
  async function position(n, letter) {
    assert.equal(await nav.locator('.dw-current').innerText(), n + ' из ' + total);
    assert.equal(await current.count(), 1);
    assert.equal(await current.locator('math').textContent(), letter);
  }
  async function click(button) {
    await button.click();
    await idle();
  }
  await load(false);
  await position(1, 'x');
  assert.match(await rows.nth(1).innerText(), /Таблица 1.*ячейка 1, 1/);
  assert.match(await rows.first().locator('.dw-chapter').innerText(), /Расчёт.*абзаца 1/);
  assert.match(await rows.nth(2).locator('.dw-chapter').innerText(), /Расчёт.*абзаца 4/);
  assert.equal(await get('rows').locator('[data-kind=formula]').count(), 12);
  await chapter.selectOption({ index: 1 });
  await idle();
  assert.equal(await rows.count(), 2);
  await chapter.selectOption({ index: 2 });
  await idle();
  assert.equal(await rows.count(), 12);
  assert.match(await rows.last().locator('.dw-access').innerText(), /только просмотр/i);
  await click(get('reset'));
  await load(true);
  await position(1, 'y');
  for (let i = 0; i < 12; i++) await click(nav.locator('.dw-next'));
  await position(13, 'x');
  await click(nav.locator('.dw-prev'));
  await position(12, 'z');
  await click(nav.locator('.dw-next'));
  await position(13, 'x');
  if (word) {
    assert.match(await get('scope').innerText(), /основной текст.*[Кк]олонтитулы.*сноски/);
    assert.match(await skips.locator('[data-kind=formula]').textContent(), /Скрытый фрагмент/);
  } else {
    assert.match(await rows.nth(2).innerText(), /Верхний колонтитул/);
    assert.match(await rows.nth(3).innerText(), /Сноска 7/);
  }
  for (const [kind, pattern] of [['field', /13/], ['picture', /кандидат.*не подтверждена/i], ['ole', /OLE/]]) {
    const item = skips.locator('[data-kind=' + kind + ']');
    assert.match(await item.textContent(), pattern);
    if (word) assert.equal(await item.locator('button,a').count(), 0);
  }
  const extra = get(word ? 'extra' : 'advanced');
  await extra.locator('summary').click();
  if (!word) {
    for (const kind of ['picture', 'ole', 'field']) {
      await get('filters').locator('[name=kind]').selectOption(kind);
      await idle();
      assert.equal(await rows.count(), kind === 'field' ? 12 : 1);
      assert.equal(await rows.first().getAttribute('data-kind'), kind);
      assert.equal(await rows.locator('math, object, embed, .dw-edit:visible').count(), 0);
      if (kind === 'picture') assert.match(await rows.innerText(), /кандидат.*не подтверждена/i);
    }
    await click(get('reset'));
    await extra.locator('summary').click();
  }
  await get('filters').locator('[name=number]').fill('1');
  await idle();
  assert.equal(await rows.count(), 1);
  assert.match(await current.innerText(), /Формула \(1\)/);
  assert.equal(await current.locator('math').textContent(), 'x');
  assert.match(await current.locator('.dw-access').innerText(), word ? /Перейти/ : /Править/);
  for (const step of ['prev', 'next']) assert.ok(await nav.locator('.dw-' + step).isDisabled());
  await current.locator(word ? '.wt-jump' : '.dw-edit').click();
}

export async function checkCopy(start, idle) {
  const { page, dw, upload, done } = await start();
  await check(dw, () => idle(page), async moved => {
    await upload(documentBytes(moved));
    await dw('document').waitFor();
    await idle(page);
  }, false);
  await dw('return').waitFor();
  assert.equal(await page.locator('#source').inputValue(), 'x');
  await done('Навигация по копии DOCX после перестановки абзацев');
}

export async function checkWord(open) {
  const { ctx, p, get, nav, requests, ready } = await open(1050, 760);
  try {
    await check(get, async () => {}, async moved => {
      await p.evaluate(rows => window.chrome.webview.setInventory(rows), wordRows(documentBytes(moved)));
      await (moved ? get('refresh') : nav).click();
      await ready();
    }, true);
    await get('next').waitFor();
    assert.deepEqual((await requests('tools.goto')).map(r => r.target), ['m13']);
    assert.match(await get('outcome').innerText(), /выделена/);
    assert.equal((await requests('tools.apply')).length, 0);
    console.log('Word model navigation after paragraph reordering OK');
  } finally { await ctx.close(); }
}
