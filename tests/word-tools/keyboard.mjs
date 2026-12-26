import assert from 'node:assert/strict';

// Keep exactly the same keystrokes on either side of the host reply. Losing
// the pager's tab stop can redirect the next Enter to the write command.
export async function checkKeyboard(open, report) {
  for (const width of [930, 320]) {
    const { ctx, p, nav, ready, key, get, prepared, requests } = await open(width, 700);
    try {
      await p.evaluate(() => window.chrome.webview.pages());
      await nav.click();
      await ready();
      await get('symbol').fill('T');
      await get('role').selectOption('denominator');
      await get('replace').fill('τ');
      const all = get('all');
      const next = get('page').getByRole('button', { name: 'Дальше' });
      const back = get('page').getByRole('button', { name: 'Назад' });
      const first = get('rows').locator('[data-id=m1]');
      const math = first.locator('.dw-math').first();
      const focused = el => el.evaluate(node => document.activeElement === node);
      const snapshot = () => p.evaluate(() => window.chrome.webview.read());
      const before = await snapshot();
      const delays = [];
      async function select() {
        await p.evaluate(() => { window.chrome.webview.hold = 'tools.prepare'; });
        await all.focus();
        await key('Space');
        await p.waitForFunction(() => window.chrome.webview.held.length === 1);
        assert.ok(await get('apply').isDisabled());
      }
      async function answer(otherTab = false) {
        await p.evaluate(() => window.chrome.webview.release());
        if (otherTab) await p.waitForFunction(() => !document.getElementById('wt-apply').disabled);
        else await prepared();
        assert.equal(await get('apply').textContent(), 'Применить 12 замен');
      }
      for (const late of [false, true]) {
        await select();
        if (!late) await answer();
        await key('Shift+Tab');
        assert.ok(await focused(next));
        await key('Enter');
        assert.ok(await focused(next));
        assert.match(await get('page').innerText(), /13–24 из 29/u);
        const node = await next.elementHandle();
        if (late) await answer();
        const keptNext = await focused(node);
        await key('Shift+Tab');
        const reachedBack = await focused(back);
        await key('Enter');
        assert.equal((await requests('tools.apply')).length, 0, 'Enter при возврате на страницу отправил замену');
        assert.ok(keptNext && reachedBack, 'После проверки не сохранён порядок «Дальше», «Назад»');
        assert.match(await get('page').innerText(), /1–12 из 29/u);
        assert.ok(await focused(next));
        assert.equal(await get('rows').locator('.dw-added').count(), 12);
        await all.uncheck();

        await select();
        if (!late) await answer();
        await math.focus();
        await math.evaluate(box => {
          window.scrollFinished = false;
          box.addEventListener('scrollend', () => { window.scrollFinished = true; }, { once: true });
        });
        await key('ArrowRight');
        await p.waitForFunction(() => window.scrollFinished && document.activeElement.scrollLeft > 0);
        const left = await math.evaluate(box => {
          // Use a known position after the smooth key scroll has finished.
          box.scrollTo({ left: 77, behavior: 'instant' });
          return box.scrollLeft;
        });
        assert.equal(left, 77);
        const box = await math.elementHandle();
        if (late) await answer();
        await first.locator('.dw-math[tabindex="0"]').nth(1).waitFor();
        assert.ok(await focused(box), 'Потерян фокус длинной исходной формулы');
        const after = await math.evaluate(node => node.scrollLeft);
        assert.equal(after, left, 'Сброшена прокрутка при поступлении предпросмотра');
        await key('Tab');
        assert.ok(await focused(first.locator('.dw-math').nth(1)), 'После «До» должна следовать формула «После»');
        delays.push({ late, keptNext, reachedBack, left, after });
        await all.uncheck();
      }
      await select();
      await key('Shift+Tab');
      await key('Enter');
      await key('Shift+Tab');
      const previous = await back.elementHandle();
      await answer();
      assert.ok(await focused(previous));
      await key('Tab');
      assert.ok(await focused(next));
      await key('Shift+Tab');
      await key('Enter');
      assert.ok(await focused(next));
      await all.uncheck();
      for (const control of [get('replace'), get('role'), get('all'), first.locator('input'), get('extra').locator('summary')]) {
        await select();
        await control.focus();
        const node = await control.elementHandle();
        await answer();
        assert.ok(await focused(node), 'Сброшен фокус элемента управления при позднем ответе');
        await all.uncheck();
      }
      for (const [selector, otherTab] of [['#wt-rows .wt-jump', false], ['#wt-refresh', false], ['#wt-number', true]]) {
        await p.evaluate(({ selector, otherTab }) => {
          window.chrome.webview.hold = 'tools.prepare';
          document.getElementById('wt-all').click();
          if (otherTab) document.getElementById('wt-numbers-tab').click();
          document.querySelector(selector).focus();
        }, { selector, otherTab });
        const node = await p.locator(selector).first().elementHandle();
        await p.waitForFunction(() => window.chrome.webview.held.length === 1);
        assert.ok(await focused(node));
        assert.equal(await node.getAttribute('aria-disabled'), 'true');
        await key('Enter');
        assert.equal((await requests('tools.scan')).length, 1);
        await answer(otherTab);
        assert.ok(await focused(node), 'Фокус ушёл на скрытую вкладку');
        assert.equal(await node.getAttribute('aria-disabled'), null);
        if (otherTab) await get('search-tab').click();
        await all.uncheck();
      }
      assert.deepEqual(await snapshot(), before);
      for (const action of ['apply', 'number', 'reference', 'update', 'goto']) {
        assert.equal((await requests('tools.' + action)).length, 0);
      }
      report[width + '-keyboard'] = { delays, writes: 0 };
    } finally { await ctx.close(); }
  }
}
