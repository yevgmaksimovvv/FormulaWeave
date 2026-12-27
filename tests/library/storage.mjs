import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {freshProfile, run} from './driver.mjs';
import {encodeLibrary} from '../../src/library/catalog.js';
import {seed} from './profiles.mjs';

// Run the original client and codec in the same offline origin as the build.
// Only these two pinned modules come from Git. No checkout or fixture on disk.
const release = '9108f60148c146046b9f8369f3bfc0cbe712066d';
const fixture = await build({
  bundle:true, write:false, format:'iife', target:'es2022',
  plugins:[{name:'release', setup(builder) {
    builder.onResolve({filter:/^release$/}, () => ({path:'storage.js', namespace:'old'}));
    builder.onResolve({filter:/^\.\/catalog\.js$/, namespace:'old'}, () => ({path:'catalog.js', namespace:'old'}));
    builder.onLoad({filter:/.*/, namespace:'old'}, ({path}) => ({
      contents:execFileSync('git', ['show', release + ':src/library/' + path], {encoding:'utf8'}),
    }));
  }}],
  stdin:{resolveDir:process.cwd(), contents:`
    import {createStore as legacy} from 'release';
    import {createStore, Conflict} from './src/library/storage.js';
    import {createFormatting} from './src/library/format.js';
    import {createSession} from './src/ui/session.js';
    import {makeDraft} from './src/ui/model.js';
    import {openDocumentScope} from './src/storage/drafts.js';
    const session = createSession();
    const format = createFormatting(session, makeDraft);
    window.testStorage = {
      session, format, openDocumentScope, Conflict,
      async open(old = false) {
        const store = (old ? legacy : createStore)(format.read);
        await store.load();
        return store;
      },
    };
  `},
});
// These migration and quota fixtures control the very first IDB write.
// The autosave path has separate restart and storage denial coverage in drafts.mjs.
const init = {content:"localStorage.setItem('fw.draft1.off','1');\n" + fixture.outputFiles[0].text};
const original = {name:'Дробь', format:'latex', source:'  \\frac{x+1}{2}  ', color:'#245BBC', variant:'bold-italic', review:true};
const backup = await encodeLibrary([original]);
const second = {...original, name:'Выражение', source:'y+2', variant:'italic'};

function records(page, change) {
  return page.evaluate(async change => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('formulaweave.library', 1);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('library', change ? 'readwrite' : 'readonly');
        const table = tx.objectStore('library');
        if (change) table.put(change.value, change.key);
        const keys = table.getAllKeys(), values = table.getAll();
        tx.oncomplete = () => resolve(Object.fromEntries(keys.result.map((key, i) => [key, values.result[i]])));
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, change);
}

const openStore = (page, old = false) => page.evaluate(async old => (await testStorage.open(old)).state, old);
const legacyWrite = (page, items) => page.evaluate(async items => {
  const store = await testStorage.open(true);
  return (await store.commit(store.state, items)).mode;
}, items);

await freshProfile(async profile => {
  await run(profile, async ui => {
    assert.deepEqual(await records(ui.page), {});
    await ui.set('x+1');
    assert.deepEqual(await records(ui.page), {});
    assert.equal(await legacyWrite(ui.page, [original]), 'local');
    assert.deepEqual(await records(ui.page), {catalog:backup});
  }, {init});
  // Restart twice to exercise actual persisted migration and rollback.
  await run(profile, async ui => {
    await ui.library();
    assert.equal(await ui.download(), backup);
    const before = await records(ui.page);
    assert.equal(before.catalog, backup);
    assert.equal(JSON.parse(before.templates).version, 2);
    assert.equal(JSON.parse(before.templates).checksum, JSON.parse(backup).checksum);
    assert.deepEqual((await openStore(ui.page)).items, [original]);
    assert.deepEqual(await records(ui.page), before);
    await ui.upload(await encodeLibrary([second]));
    await ui.confirm();
    assert.deepEqual(JSON.parse(await ui.download()).items, [second, original]);
    assert.deepEqual(await ui.page.evaluate(async () => {
      const {format, session, open} = testStorage;
      session.setDraft('z', 'latex', {context:'word.old'});
      format.insert((await open()).state.items[1]);
      return [session.current.draft.context, session.current.draft.appearance.base.context];
    }), [null, null]);
  }, {init});
  await run(profile, async ({page}) => {
    assert.deepEqual((await openStore(page, true)).items, [second, original]);
    const old = await records(page);
    assert.equal(await legacyWrite(page, [original]), 'local');
    assert.deepEqual(await records(page), {templates:old.templates, catalog:backup});
    assert.deepEqual((await openStore(page)).items, [original]);
    assert.notEqual((await records(page)).templates, old.templates);
    assert.deepEqual((await openStore(page, true)).items, [original]);
  }, {init});
});
console.log('Пустой профиль, 0.1.0, миграция, исходник и оформление, откат с записью и возврат OK');

// Abort an actual IDB transaction after request success, or throw a quota
// exception on the second put after the legacy payload is already queued.
async function interrupt(page, fault) {
  await page.evaluate(fault => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      if (key !== 'templates') return put.call(this, value, key);
      IDBObjectStore.prototype.put = put;
      if (fault === 'quota') throw new DOMException('Full', 'QuotaExceededError');
      const request = put.call(this, value, key);
      request.onsuccess = () => this.transaction.abort();
      return request;
    };
  }, fault);
}

await freshProfile(profile => run(profile, async ({page}) => {
  for (const damaged of [
    backup.replace('x+1', 'x+2'), await encodeLibrary([original, {...second, source:'\\frac{'}]),
    JSON.stringify({...JSON.parse(backup), version:3}), undefined,
  ]) {
    await seed(page, damaged);
    const result = await openStore(page);
    assert.equal(result.mode, 'memory');
    assert.deepEqual(result.items, []);
    assert.deepEqual(await records(page), {catalog:damaged});
  }
  await seed(page, backup);
  for (const fault of ['abort', 'quota']) {
    await interrupt(page, fault);
    const result = await openStore(page);
    assert.equal(result.mode, 'memory');
    assert.deepEqual(result.items, [original]);
    assert.deepEqual(await records(page), {catalog:backup});
  }
  // Lose access after the migration commits but before the verification read.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      if (key === 'templates') {
        IDBObjectStore.prototype.put = put;
        indexedDB.open = () => {
          delete indexedDB.open;
          throw new DOMException('Denied', 'SecurityError');
        };
      }
      return put.call(this, value, key);
    };
  });
  assert.equal((await openStore(page)).mode, 'memory');
  const migrated = await records(page);
  assert.ok(migrated.templates);
  assert.equal(migrated.catalog, backup);
  assert.equal((await openStore(page)).mode, 'local');
  const before = await records(page);
  assert.deepEqual(before, migrated);
  for (const fault of ['abort', 'quota']) {
    await interrupt(page, fault);
    const result = await page.evaluate(async second => {
      const store = await testStorage.open();
      return store.commit(store.state, [second]);
    }, second);
    assert.equal(result.mode, 'memory');
    if (fault === 'quota') assert.match(result.message, /места/);
    assert.deepEqual(result.items, [second]);
    assert.deepEqual(await records(page), before);
    assert.deepEqual((await openStore(page, true)).items, [original]);
  }
  for (const value of ['{', JSON.stringify({...JSON.parse(before.templates), version:3})]) {
    const saved = await records(page, {key:'templates', value});
    assert.equal((await openStore(page)).mode, 'memory');
    assert.deepEqual(await records(page), saved);
  }
  await records(page, {key:'templates', value:before.templates});
  await page.evaluate(() => Object.defineProperty(window, 'indexedDB', {
    configurable:true, get() { throw new DOMException('Denied', 'SecurityError'); },
  }));
  assert.equal((await openStore(page)).mode, 'memory');
  await page.reload();
  assert.deepEqual(await records(page), before);
  await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('formulaweave.library', 2);
    open.onsuccess = () => { open.result.close(); resolve(); };
    open.onerror = () => reject(open.error);
  }));
  const future = await openStore(page);
  assert.equal(future.mode, 'memory');
  assert.match(future.message, /версия/);
}, {init}));
console.log('Повреждение, неизвестные версии, отказ, квота и прерывание миграции и обновления OK');

await freshProfile(profile => run(profile, async ({page}, open) => {
  await seed(page, backup);
  await page.evaluate(async () => { window.pending = await testStorage.open(); });
  const peer = await open();
  await peer.page.evaluate(async ([other, back]) => {
    const store = await testStorage.open();
    await store.commit(store.state, [other]);
    await store.commit(store.state, [back]);
  }, [second, original]);
  await assert.rejects(page.evaluate(() => pending.commit(pending.state, [])), /другом окне/);
  assert.equal(await page.evaluate(() => pending.state.mode), 'stale');
  assert.deepEqual(await page.evaluate(async () => (await pending.load()).items), [original]);
  assert.equal((await records(page)).catalog, backup);
}, {init}));
console.log('Два окна обнаруживают смену ревизии даже после возврата исходной строки OK');

await freshProfile(async profile => {
  // Use Chromium's own quota manager on an intercepted HTTPS origin. It
  // checks space at commit even if all individual put requests succeeded.
  await run(profile, async ({page}) => {
    await seed(page, backup);
    assert.equal((await openStore(page)).mode, 'local');
  }, {init, virtual:true});
  await run(profile, async ({page}) => {
    const session = await page.context().newCDPSession(page);
    const origin = new URL(page.url()).origin;
    const before = await records(page);
    await session.send('Storage.overrideQuotaForOrigin', {origin, quotaSize:1});
    const result = await page.evaluate(async second => {
      const store = await testStorage.open();
      return store.commit(store.state, [second, ...store.state.items]);
    }, second);
    assert.equal(result.mode, 'memory');
    assert.match(result.message, /места/);
    assert.deepEqual(result.items, [second, original]);
    assert.deepEqual(await records(page), before);
  }, {init, virtual:true});
});
console.log('Отказ в записи при ограничении квоты самого Chromium OK');

const draft = {source:'  \\frac{a}{  ', format:'latex', variant:'italic', color:'#087558'};
const a = '12345678-5555-4444-8444-123456789012';
const b = '12345678-5555-4444-8444-123456789013';

function scopes() {
  const {openDocumentScope} = testStorage;
  window.left = openDocumentScope('12345678-5555-4444-8444-123456789012', {
    documentId:'private-id', windowId:'private-window', token:'secret', context:'word.old',
  });
  window.right = openDocumentScope('12345678-5555-4444-8444-123456789013', {});
}

await freshProfile(async profile => {
  await run(profile, async ({page}) => {
    await page.evaluate(scopes);
    assert.deepEqual(await records(page), {});
    await page.evaluate(async ([id, draft]) => {
      window.empty = await left.draft(id);
      await empty.save(draft);
    }, [a, draft]);
    assert.deepEqual(await page.evaluate(async ([a, b]) => [
      (await left.draft(a)).value, (await left.draft(b)).value, (await right.draft(a)).value,
    ], [a, b]), [draft, null, null]);
    assert.deepEqual((await openStore(page)).items, []);
    const stored = await records(page);
    assert.equal(Object.keys(stored).length, 1);
    assert.doesNotMatch(JSON.stringify(stored), /private|secret|word\.old|windowId|documentId|token|context|12345678-/);
    await page.evaluate(async id => { window.savedDraft = await left.draft(id); }, a);
    await assert.rejects(page.evaluate(value => savedDraft.save({...value, token:'secret'}), draft), /прочитать/);
    await page.evaluate(() => left.close());
    assert.equal(await page.evaluate(() => left.document), undefined);
    await assert.rejects(page.evaluate(() => savedDraft.clear()), /AbortError/);
    assert.deepEqual(await records(page), stored);
  }, {init});
  await freshProfile(other => run(other, async ({page}) => {
    await page.evaluate(scopes);
    assert.equal(await page.evaluate(async id => (await left.draft(id)).value, a), null);
  }, {init}));
  await run(profile, async ({page}) => {
    await page.evaluate(scopes);
    assert.deepEqual(await page.evaluate(async id => {
      window.stale = await left.draft(id);
      return stale.value;
    }, a), draft);
    await page.evaluate(async ([id, draft]) => (await left.draft(id)).save({...draft, source:'x'}), [a, draft]);
    await assert.rejects(page.evaluate(() => stale.clear()), /изменился/);
    await page.evaluate(async id => (await left.draft(id)).clear(), a);
    await assert.rejects(page.evaluate(draft => stale.save(draft), draft), /изменился/);
    assert.equal(await page.evaluate(async id => (await left.draft(id)).value, a), null);
    await page.evaluate(async ([id, draft]) => (await left.draft(id)).save(draft), [a, draft]);
    const [[key, text]] = Object.entries(await records(page));
    for (const value of [text.replace('frac', 'sqrt'), JSON.stringify({...JSON.parse(text), context:'word.old'})]) {
      await records(page, {key, value});
      await assert.rejects(page.evaluate(id => left.draft(id), a), /прочитать/);
      assert.deepEqual(await records(page), {[key]:value});
    }
  }, {init});
});
console.log('Черновик переживает перезапуск, разделён по профилям, документам и окнам, без права записи в Word OK');

await freshProfile(profile => run(profile, async ({page}, open) => {
  const peer = (await open()).page;
  await page.evaluate(scopes);
  await peer.evaluate(scopes);
  await page.evaluate(async ([a, b]) => {
    window.otherWindow = await left.draft(b);
    window.otherDocument = await right.draft(a);
  }, [a, b]);
  // Start with a missing key, repeat with an already cleared revision.
  let previous;
  for (let cycle = 0; cycle < 2; cycle++) {
    assert.equal(await page.evaluate(async id => {
      window.first = await left.draft(id);
      return first.value;
    }, a), null);
    await peer.evaluate(async ([id, draft]) => {
      await (await left.draft(id)).save(draft);
      await (await left.draft(id)).clear();
    }, [a, draft]);
    assert.equal(await page.evaluate(async draft => {
      try { await first.save(draft); }
      catch (error) { return error instanceof testStorage.Conflict; }
      return false;
    }, draft), true);
    assert.equal(await peer.evaluate(async id => (await left.draft(id)).value, a), null);
    const rows = Object.entries(await records(peer));
    assert.equal(rows.length, 1);
    const [[key, text]] = rows;
    assert.match(key, /^draft:[0-9a-f]{64}$/u);
    const {revision} = JSON.parse(text);
    assert.match(revision, /^[0-9a-f-]{36}$/u);
    assert.notEqual(revision, previous);
    previous = revision;
    const data = {version:1, revision, value:null};
    const checksum = createHash('sha256').update(JSON.stringify({key, data})).digest('hex');
    assert.deepEqual(JSON.parse(text), {...data, checksum});
  }
  await page.evaluate(async draft => {
    await otherWindow.save(draft);
    await otherDocument.save(draft);
  }, draft);
  assert.deepEqual(await peer.evaluate(async ([a, b]) => [
    (await left.draft(a)).value, (await left.draft(b)).value, (await right.draft(a)).value,
  ], [a, b]), [null, draft, draft]);
}, {init}));
console.log('Два окна не могут вернуть удалённый черновик через прежний пустой снимок OK');
