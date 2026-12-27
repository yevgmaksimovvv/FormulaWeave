import assert from 'node:assert/strict';

export async function keyboard(page) {
  const field = page.frameLocator('#surface').locator('#editor');
  const active = () => page.evaluate(() => {
    const node = document.activeElement;
    return node.id === 'surface' ? 'frame/' + node.contentDocument.activeElement.id : node.id;
  });
  let expectedKeys, expectedFocus;
  async function press(...keys) {
    for (const key of keys) {
      // Count physical test commands delivered to the frame, never form commands.
      const before = await active();
      if (before.startsWith('frame/')) expectedKeys++;
      await page.keyboard.press(key);
      const after = await active();
      if (after !== before && after.startsWith('frame/')) expectedFocus++;
    }
  }
  async function tabTo(id, backwards = false) {
    const path = [await active()];
    for (let i = 0; path.at(-1) !== id && i < 20; i++) {
      await press(backwards ? 'Shift+Tab' : 'Tab');
      path.push(await active());
    }
    assert.equal(path.at(-1), id, `Keyboard path to ${id}: ${path.join(' > ')}`);
  }
  async function trayOrder() {
    const rects = await page.locator('.tray button').evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect()).map(({ x, y }) => [y, x]));
    assert.deepEqual(rects, rects.slice().sort(([y, x], [v, u]) => y - v || x - u));
  }
  async function start(order) {
    await page.reload();
    await trayOrder();
    await tabTo('agree');
    await press('Enter');
    await tabTo('order');
    for (let i = 1; i < order; i++) await press('ArrowDown');
    await tabTo('start');
    await press('Enter');
    await page.locator('#task').waitFor();
    await field.waitFor();
    assert.equal(await active(), 'frame/editor');
    expectedKeys = expectedFocus = 0;
    await trayOrder();
  }
  async function checkReport(completed) {
    await trayOrder();
    await tabTo('early');
    await press('Enter');
    await trayOrder();
    const [row] = JSON.parse(await page.locator('#preview').textContent()).tasks;
    assert.equal(row.completed, completed);
    assert.deepEqual([row.firstCorrect, row.finalCorrect], completed ? [true, true] : [null, null]);
    assert.deepEqual([row.actions.keys, row.actions.pointers], [expectedKeys, 0]);
    assert.equal(row.actions.focus, expectedFocus);
  }

  async function complete(order, delayed = false) {
    // The same variant in MathLive and FormulaWeave. Leave and re-enter both ways.
    await start(order);
    if (delayed) await page.clock.runFor(100);
    await press('ArrowLeft');
    assert.equal(await active(), 'frame/editor');
    await press(...'sqrtm+2', 'ArrowRight', ...'/n-5');
    assert.equal(await field.evaluate(node => node.value), '\\frac{\\sqrt{m+2}}{n-5}');
    await tabTo('stop');
    await tabTo('frame/editor', true);
    await tabTo('leave', true);
    await tabTo('frame/editor');
    await tabTo('checkpoint');
    await press('Enter', 'ArrowRight', 'ArrowRight');
    assert.ok(['frame/editor', 'frame/source'].includes(await active()));
    await press('ArrowLeft', 'Backspace', '7');
    assert.equal(await field.evaluate(node => node.value), '\\frac{\\sqrt{m+2}}{n-7}');
    await tabTo('checkpoint');
    if (delayed) await page.clock.runFor(100);
    assert.equal(await active(), 'checkpoint');
    await press('Enter');
    assert.equal(await page.locator('#surface').count(), 0);
    await checkReport(true);
  }

  await page.setViewportSize({ width: 1366, height: 768 });
  for (const order of [4, 3]) await complete(order);

  await page.setViewportSize({ width: 320, height: 700 });
  for (const order of [4, 3]) {
    await start(order);
    await press(...'frac');
    const before = await field.evaluate(node => node.position);
    await press('Tab');
    assert.equal(await active(), 'frame/editor');
    assert.ok(await field.evaluate(node => node.position) > before);
    await press('Shift+Tab');
    assert.equal(await active(), 'frame/editor');
    assert.equal(await field.evaluate(node => node.position), before);
    await tabTo('stop');
    await press('Enter');
    await checkReport(false);

    await start(order);
    await tabTo('leave', true);
    await press('Enter');
    assert.equal(await page.locator('iframe, form, #download, #preview, #time').count(), 0);
  }

  // Repeat on the narrow screen. Settle the initial field focus, then let
  // MathLive's 60 ms restore timer run only after Tab reaches the final button.
  const time = Date.UTC(2026, 0, 1);
  await page.clock.install({ time: new Date(time) });
  await page.clock.pauseAt(new Date(time + 1000));
  for (const order of [4, 3]) await complete(order, true);
  await page.clock.resume();
}
