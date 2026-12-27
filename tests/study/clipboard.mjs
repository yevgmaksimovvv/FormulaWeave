import assert from 'node:assert/strict';

export function installClipboardSpy() {
  const calls = window.clipboardCalls = [];
  const keys = window.clipboardKeys = [];
  window.addEventListener('keydown', event => {
    if (['Cut', 'Copy', 'Paste'].includes(event.code)) {
      keys.push({ event, target: event.target.id });
    }
  }, true);
  Object.defineProperty(navigator, 'clipboard', { value: {
    async readText() { calls.push('readText'); return 'fakeCanary'; },
    async read() { calls.push('read'); return []; },
    async writeText() { calls.push('writeText'); },
    async write() { calls.push('write'); },
  } });
  document.execCommand = name => { calls.push(name); return false; };
  for (const name of ['copy', 'cut', 'paste']) {
    window.addEventListener(name, event => event.preventDefault(), true);
  }
}

export async function clipboard(page, start) {
  const cdp = await page.context().newCDPSession(page);
  const surface = page.frameLocator('#surface');
  const field = surface.locator('#editor');
  for (const order of [1, 2]) {
    await page.click('#restart');
    await start(order);
    await field.waitFor();
    assert.equal(await surface.locator('#source').count(), order === 1 ? 1 : 0);
    await page.keyboard.type('x+1');
    const state = () => field.evaluate(async node => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return [node.value, window.clipboardCalls];
    });
    const expected = ['x+1', []];
    assert.deepEqual(await state(), expected);
    for (const key of ['Paste', 'Copy', 'Cut']) {
      for (const type of ['rawKeyDown', 'keyUp']) {
        await cdp.send('Input.dispatchKeyEvent', { type, key, code: key });
      }
      assert.deepEqual(await state(), expected, key);
    }
    assert.deepEqual(await field.evaluate(() => window.clipboardKeys.map(({ event, target }) =>
      [event.code, target, event.defaultPrevented])),
      ['Paste', 'Copy', 'Cut'].map(key => [key, 'editor', true]));
    const results = await field.evaluate(node => {
      node.select();
      const commands = ['pasteFromClipboard', ['cutToClipboard'], 'copy-to-clipboard',
        ['performWithFeedback', 'pasteFromClipboard'], 'performWithFeedback(copyToClipboard)'];
      return [node, window.mathVirtualKeyboard].flatMap(target =>
        commands.map(command => target.executeCommand(command)));
    });
    assert.ok(results.every(result => result === false));
    assert.deepEqual(await state(), expected);
    // Exercise the bundled MathLive implementation beneath the instance guard.
    // Neither the async API nor the legacy document command may reach the spy.
    await field.evaluate(node => {
      const { executeCommand } = Object.getPrototypeOf(node);
      for (const command of ['pasteFromClipboard', 'copyToClipboard', 'cutToClipboard']) {
        executeCommand.call(node, command);
      }
    });
    assert.deepEqual(await state(), expected);
    assert.deepEqual(await page.evaluate(() => window.clipboardCalls), []);
    await field.evaluate(() => document.fonts.ready);
    await page.click('#leave');
  }
  await cdp.detach();
}
