import assert from 'node:assert/strict';
import {resolve, sep} from 'node:path';
import {chromium} from 'playwright';
import {freshProfile, run as runHost} from './driver.mjs';
import {installHost} from './word.mjs';

const origin = 'https://localtest.invalid';
const dist = resolve('dist');
const inputs = ['  \\frac{\\mathbb{R}^n}{  ', '  \\frac{a}{  '];
const panel = 'details.fw-recovery';
const rows = '.fw-draft-row';
const keys = p => p.evaluate(() => Object.keys(localStorage)
  .filter(k => /^(fw\.pending1\.)?fw\.draft1\.web\./.test(k)).sort());

async function run(profile, test, deny = false) {
  const ctx = await chromium.launchPersistentContext(profile, {
    headless:true, offline:true, serviceWorkers:'block', permissions:[], locale:'ru-RU',
    args:['--disable-background-networking'],
  });
  const errors = [];
  try {
    await ctx.addInitScript(deny => {
      for (const name of ['copy','cut','paste']) addEventListener(name, e => {
        e.preventDefault();
        e.stopImmediatePropagation();
      }, true);
      Object.defineProperty(navigator, 'clipboard', {value:undefined});
      if (deny === 'db') IDBFactory.prototype.open = () => {
        throw new DOMException('Unavailable', 'SecurityError');
      };
      if (deny === true) Storage.prototype.setItem = () => {
        throw new DOMException('Full', 'QuotaExceededError');
      };
    }, deny);
    await ctx.route('**/*', route => {
      const req = route.request(), url = new URL(req.url());
      const file = resolve(dist, decodeURIComponent(url.pathname.slice(1)) || 'index.html');
      if (url.origin !== origin || !file.startsWith(dist + sep) ||
          req.method() !== 'GET' || url.search || ['fetch','xhr'].includes(req.resourceType())) {
        errors.push(req.resourceType());
        return route.abort();
      }
      return route.fulfill({path:file});
    });
    async function open() {
      const p = await ctx.newPage();
      p.setDefaultTimeout(7500);
      p.on('pageerror', e => errors.push(e.message));
      await p.goto(origin + '/');
      await p.locator(panel + ' summary').waitFor();
      assert.equal(await p.inputValue('#source'), '');
      return p;
    }
    await test(open);
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
}

async function show(p) {
  if (!await p.locator(panel).evaluate(el => el.open)) await p.click(panel + ' summary');
}

async function count(p, n) {
  await p.waitForFunction(([s,n]) => document.querySelectorAll(s).length === n, [rows,n]);
}

async function restore(open, n, i) {
  const p = await open();
  await show(p);
  await count(p, n);
  await p.locator(rows).nth(i).locator('.fw-draft-open').click();
  await p.waitForFunction(() => document.querySelector('#source').value !== '');
  assert.equal(await p.inputValue('#format'), 'latex');
  return p;
}

await freshProfile(async profile => {
  await run(profile, async open => {
    const pages = [await open(), await open()];
    for (const p of pages) {
      await p.locator(panel + '[data-ready=yes]').waitFor();
      await p.selectOption('#format', 'latex');
    }
    await Promise.all(pages.map(async (p,i) => {
      await p.fill('#source', inputs[i]);
      await p.close();
    }));
  });

  let edited;
  await run(profile, async open => {
    const seen = [];
    for (const i of [0,1]) {
      const p = await restore(open, 2, i);
      seen.push(await p.inputValue('#source'));
      if (i === 1) {
        edited = seen[i].trimEnd() + 'b}';
        await p.fill('#source', edited);
      }
      await p.close();
    }
    assert.deepEqual(seen.sort(), [...inputs].sort());
  });

  await run(profile, async open => {
    const seen = [];
    for (const i of [0,1,2]) {
      const p = await restore(open, 3, i);
      seen.push(await p.inputValue('#source'));
      await p.close();
    }
    assert.deepEqual(seen.sort(), [...inputs, edited].sort());
    const p = await open();
    await show(p);
    await count(p, 3);
    for (const n of [2,1,0]) {
      await p.locator('.fw-draft-delete').first().click();
      await count(p, n);
    }
  });

  await run(profile, async open => {
    const p = await open();
    await show(p);
    assert.deepEqual(await keys(p), []);
    assert.equal(await p.locator(rows).count(), 0);
    await p.locator(panel + ' input[type=checkbox]').uncheck();
    await p.fill('#source', 'disabled+1');
    await p.reload();
    await show(p);
    assert.equal(await p.locator(panel + ' input[type=checkbox]').isChecked(), false);
    assert.deepEqual(await keys(p), []);
  });
});

await freshProfile(async profile => {
  await run(profile, async open => {
    const p = await open();
    await p.selectOption('#format', 'latex');
    await p.locator(panel + '[data-ready=yes]').waitFor();
    await p.fill('#source', inputs[0]);
    await p.reload();
    await show(p);
    await count(p, 1);
    await p.evaluate(() => {
      const k = 'fw.draft1.web.' + Date.now() + '.' + crypto.randomUUID() + '.' + crypto.randomUUID();
      localStorage.setItem(k, '{');
      localStorage.setItem('fw.pending1.' + k, '{');
    });
    await p.reload();
    await show(p);
    await p.locator(panel).filter({hasText:/поврежд|прочитать|ошиб/i}).waitFor();
    await p.locator('.fw-draft-open:enabled').click();
    await p.waitForFunction(s => document.querySelector('#source').value === s, inputs[0]);
  });
});

for (const deny of [true, 'db']) await freshProfile(profile => run(profile, async open => {
  const p = await open();
  await show(p);
  await p.locator(panel + '[data-ready=no]').waitFor();
  await p.locator(panel + ' summary').filter({hasText:'Сохранение недоступно'}).waitFor();
  await p.selectOption('#format', 'latex');
  await p.fill('#source', inputs[1]);
  await p.click('button.fw-draft-copy');
  const copy = JSON.parse(await p.inputValue('textarea.fw-draft-json'));
  assert.equal(copy.source, inputs[1]);
  assert.deepEqual(await keys(p), []);
}, deny));
console.log('Черновики, перезапуск, удаление и отказ хранения OK');

await freshProfile(async profile => {
  const options = {virtual:true, init:installHost};
  await runHost(profile, async ({page, find}) => {
    await find(panel + '[data-ready=yes]').waitFor();
    await find('#format').selectOption('latex');
    await find('#source').fill('x');
    await find(panel + ' summary').filter({hasText:'Сохранено локально'}).waitFor();
    await find('#word-insert').click();
    await page.waitForFunction(() => window.testEditor.getDraft().context?.startsWith('word.'));
    await find('#source').fill('y');
  }, options);

  await runHost(profile, async ({page, find}) => {
    await page.waitForFunction(() => window.chrome.webview.calls.length === 1 &&
      !document.querySelector('#word-selection').disabled);
    await show(page);
    const entry = find('.fw-draft-row').filter({hasText:'Word'});
    // Before and after the insertion belong to separate contexts.
    // The first save was already committed before the second slot was created.
    await count(page, 2);
    assert.equal(await entry.count(), 2);
    await entry.first().locator('.fw-draft-open').click();
    await page.waitForFunction(() => document.querySelector('#source').value === 'y');
    assert.equal(await page.evaluate(() => window.testEditor.getDraft().context), null);
    for (const selector of [null, '#undo', '#redo']) {
      if (selector) await find(selector).click();
      assert.ok(await find('#word-insert').isDisabled());
      assert.ok(await find('#word-target').isHidden());
    }
    assert.equal(await find('#source').inputValue(), 'y');
    assert.deepEqual(await page.evaluate(() => window.chrome.webview.calls.map(c => c.action)), ['selection']);
  }, options);
});
console.log('First edit after binding and restored Word draft without a write target OK');

await freshProfile(async profile => {
  await run(profile, async open => {
    const a = await open(), b = await open();
    const saved = () => a.waitForFunction(() =>
      document.querySelector('.fw-recovery summary').textContent.includes('Сохранено локально'));
    await a.locator(panel + '[data-ready=yes]').waitFor();
    await a.selectOption('#format', 'latex');
    await a.fill('#source', 'x+1');
    await saved();
    await show(b);
    await count(b, 1);
    await a.fill('#source', 'x+2');
    await saved();
    await b.locator('.fw-draft-delete').click();
    await b.locator(panel + ' summary').filter({hasText:'Черновик изменился'}).waitFor();
    await count(b, 1);
    const check = await restore(open, 1, 0);
    assert.equal(await check.inputValue('#source'), 'x+2');
    await check.close();
    await b.locator('.fw-draft-delete').click();
    await count(b, 0);
    await a.fill('#source', 'x+3');
    await saved();
  });
  await run(profile, async open => {
    const p = await restore(open, 1, 0);
    assert.equal(await p.inputValue('#source'), 'x+3');
  });
});
console.log('Stale deletion rejected and new edit isolated OK');

await freshProfile(async profile => {
  const options = {virtual:true, init:installHost};
  await runHost(profile, async ({find, click}) => {
    await find(panel + '[data-ready=yes]').waitFor();
    await find('#format').selectOption('latex');
    await find('#source').fill('  x  ');
    await click('.fw-style-toggle');
    await click('[data-variant=bold]');
    await click('[data-color="#245BBC"]');
    await find(panel + ' summary').filter({hasText:'Сохранено локально'}).waitFor();
  }, options);
  await runHost(profile, async ({page, find}) => {
    await show(page);
    await find('.fw-draft-open').click();
    await page.waitForFunction(() => window.testEditor.getAppearance()?.variant === 'bold');
    const style = await page.evaluate(() => window.testEditor.getAppearance());
    assert.equal(style.color.toUpperCase(), '#245BBC');
    assert.equal(style.base.source, '  x  ');
    assert.equal(style.base.format, 'latex');
    assert.ok(!Object.hasOwn(style.base,'context'));
    assert.equal(await page.evaluate(() => window.testEditor.getDraft().context), null);
  }, options);
});
console.log('Draft formatting and original spelling restored OK');

// Deny only draft commits, after a real IndexedDB write has succeeded.
async function interruptWrites(page) {
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      if (String(key).startsWith('draft:')) throw new DOMException('Full','QuotaExceededError');
      return original.apply(this, arguments);
    };
  });
}
await freshProfile(async profile => {
  await run(profile, async open => {
    const p = await open();
    await p.locator(panel + '[data-ready=yes]').waitFor();
    await p.selectOption('#format','latex');
    await p.fill('#source','a+1');
    await p.locator(panel + ' summary').filter({hasText:'Сохранено локально'}).waitFor();
    await interruptWrites(p);
    await p.fill('#source','a+2');
    await p.locator(panel + ' summary').filter({hasText:'Сохранение недоступно'}).waitFor();
    await show(p);
    await p.click('.fw-draft-copy');
    assert.equal(JSON.parse(await p.inputValue('.fw-draft-json')).source,'a+2');
  });
  await run(profile, async open => {
    const p = await restore(open, 1, 0);
    assert.equal(await p.inputValue('#source'),'a+2');
    await interruptWrites(p);
    await show(p);
    await p.click('.fw-draft-delete');
    await p.locator(panel + ' summary').filter({hasText:'Удаление не подтверждено'}).waitFor();
  });
  await run(profile, async open => {
    const p = await open();
    await p.waitForFunction(() => !Object.keys(localStorage).some(k => k.includes('fw.draft1.web.')));
    const values = await p.evaluate(async () => {
      const read = req => new Promise((resolve,reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const db = await read(indexedDB.open('formulaweave.library'));
      try {
        const table = db.transaction('library').objectStore('library');
        const range = IDBKeyRange.bound('draft:', 'draft;');
        return (await read(table.getAll(range))).map(text => JSON.parse(text).value);
      } finally { db.close(); }
    });
    assert.deepEqual(values,[null]);
    await show(p);
    assert.deepEqual(await keys(p),[]);
  });
});
console.log('Mid-edit quota failure and interrupted deletion recovered after restart OK');

await freshProfile(async profile => {
  const options = {virtual:true, init:installHost};
  await runHost(profile, async (a, open) => {
    const ready = panel + '[data-ready=yes]';
    const saved = ui => ui.find(panel + ' summary').filter({hasText:'Сохранено локально'}).waitFor();
    await a.find(ready).waitFor();
    await a.set('x+1');
    await saved(a);
    const b = await open();
    await b.find(ready).waitFor();
    await show(b.page);
    await b.set('y+2');
    await saved(b);
    await count(b.page, 1);
    await show(a.page);
    await count(a.page, 1);
    await b.click('.fw-draft-delete');
    await count(b.page, 0);
    assert.equal(await a.source(), 'x+1');
    await b.find(panel + ' input[type=checkbox]').uncheck();
    await a.find(panel + ' summary').filter({hasText:'Выключено'}).waitFor();
    await a.set('x+3');
    await a.page.close();
    await b.click(panel + ' summary');
    await b.page.waitForFunction(() => !document.querySelector('.fw-recovery').open);
    await show(b.page);
    await count(b.page, 1);
    await b.click('.fw-draft-open');
    await b.find('.fw-draft-open').filter({hasText:'Заменить текущий ввод'}).click();
    await b.page.waitForFunction(() => document.querySelector('#source').value === 'x+1');
    assert.equal(await b.page.evaluate(() => window.testEditor.getDraft().context), null);
  }, options);
});
console.log('Active Word drafts isolated, shared opt-out and manual recovery after close OK');

await freshProfile(async profile => {
  await runHost(profile, async (a, open) => {
    const b = await open();
    const ready = ui => ui.find('.fw-history[data-ready=yes]').waitFor();
    const rows = ui => ui.find('.fw-history-row');
    const archive = async ui => {
      await ui.click('.fw-history-archive');
      await ready(ui);
    };
    for (const [ui, text] of [[a,'x+1'],[b,'y+2']]) {
      await ui.set(text);
      await ui.click('.fw-history summary');
      await ready(ui);
      assert.equal(await ui.find('.fw-history-toggle').isChecked(), false);
      await ui.find('.fw-history-toggle').check();
      await ready(ui);
      await ui.click('.fw-history-save');
      await ready(ui);
      await archive(ui);
      assert.equal(await rows(ui).count(), 1);
      assert.ok((await rows(ui).innerText()).includes(text));
    }
    await archive(a);
    assert.equal(await rows(a).count(), 1);
    await a.page.close();
    await archive(b);
    assert.equal(await rows(b).count(), 2);
    const old = rows(b).filter({hasText:'x+1'});
    await old.locator('.fw-history-open').click();
    await old.locator('.fw-history-open').filter({hasText:'Заменить текущий ввод'}).click();
    await b.page.waitForFunction(() => window.testEditor.getDraft().source === 'x+1');
    assert.equal(await b.page.evaluate(() => window.testEditor.getDraft().context), null);
    await b.click('.fw-history summary');
    await ready(b);
    await archive(b);
    await old.locator('.fw-history-delete').click();
    await ready(b);
    await archive(b);
    assert.equal(await rows(b).count(),1);
    assert.ok((await rows(b).innerText()).includes('y+2'));
  }, {virtual:true,init:installHost});
});
console.log('Active Word histories isolated, closed version restored without write authority and deleted OK');

await freshProfile(async profile => {
  const ready = ui => ui.find('.fw-history[data-ready=yes]').waitFor();
  // Same isolated origin, old single-slot writer, no Word channel yet.
  await runHost(profile, async ui => {
    await ui.set('u+45');
    await ui.click('.fw-history summary');
    await ready(ui);
    await ui.find('.fw-history-toggle').check();
    await ready(ui);
    await ui.click('.fw-history-save');
    await ready(ui);
    assert.ok((await ui.find('.fw-history-row').innerText()).includes('u+45'));
  }, {virtual:true});
  await runHost(profile, async ui => {
    const archive = async () => {
      await ui.click('.fw-history summary');
      await ready(ui);
      assert.equal(await ui.find('.fw-history-toggle').isChecked(),false);
      assert.equal(await ui.find('.fw-history-row').count(),0);
      await ui.click('.fw-history-archive');
      await ready(ui);
    };
    await archive();
    await ui.click('.fw-history-open');
    await ui.page.waitForFunction(() => window.testEditor.getDraft().source === 'u+45');
    assert.equal(await ui.page.evaluate(() => window.testEditor.getDraft().context),null);
    assert.equal(await ui.find('#word-insert').isDisabled(),true);
    await archive();
    await ui.click('.fw-history-delete');
    await ready(ui);
    await ui.click('.fw-history-archive');
    await ready(ui);
    assert.equal(await ui.find('.fw-history-row').count(),0);
  }, {virtual:true,init:installHost});
});
console.log('Previous single-slot Word history opens as a detached copy without enabling new history OK');

await freshProfile(async profile => {
  await runHost(profile, async ui => {
    await ui.click('.fw-history summary');
    const ready = () => ui.find('.fw-history[data-ready=yes]').waitFor();
    await ready();
    await ui.set('t+9');
    await ui.find('.fw-history-toggle').check();
    await ready();
    await ui.click('.fw-history-save');
    await ready();
    await ui.page.evaluate(async () => {
      const db = await new Promise((ok,fail) => {
        const request = indexedDB.open('formulaweave.library');
        request.onsuccess = () => ok(request.result);
        request.onerror = () => fail(request.error);
      });
      const tx = db.transaction('library','readwrite');
      tx.objectStore('library').put(null,'history:1');
      tx.objectStore('library').put({},'history:word:1:' + crypto.randomUUID());
      tx.objectStore('library').put('broken','history:word:1:' + crypto.randomUUID());
      await new Promise((ok,fail) => {tx.oncomplete = ok;tx.onabort = fail;});
      db.close();
    });
    for (const n of [3,2,1,0]) {
      await ui.click('.fw-history-archive');
      await ready();
      const clear = ui.find('.fw-history-damaged');
      assert.equal(await clear.count(),n);
      assert.equal(await ui.find('.fw-history-open').count(),1);
      if (!n) break;
      await clear.first().click();
      assert.equal(await clear.count(),n);
      await clear.first().click();
      await ready();
    }
    assert.equal(await ui.source(),'t+9');
  },{virtual:true,init:installHost});
});
console.log('Corrupt Word archive cleanup is explicit and preserves active history OK');
