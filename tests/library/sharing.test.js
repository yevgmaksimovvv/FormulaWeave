import assert from 'node:assert/strict';
import test from 'node:test';
import {encodeLibrary, planMerge, readBackup, replaceItem} from '../../src/library/catalog.js';
import {Conflict, createStore} from '../../src/library/storage.js';
import {createFormatting} from '../../src/library/format.js';
import {makeDraft} from '../../src/ui/model.js';

const read = createFormatting({}, makeDraft).read;
const original = {name:'Дробь', source:'x/2', format:'ascii', variant:null, color:null};
const extra = {...original, name:'Разность', source:'x-y'};
const left = {...original, source:'x/4'};
const right = {...original, source:'x/3'};

async function profile(snapshot) {
  let raw = snapshot;
  const store = createStore(read, async (expected, next) => {
    if (next === undefined) return raw;
    if (expected !== raw) throw new Conflict();
    raw = next;
  });
  assert.equal((await store.load()).mode, 'local');
  return store;
}

// Test-only decision after preview. Bind confirmation to the state actually reviewed.
async function preview(store, snapshot) {
  const before = store.state;
  const incoming = await readBackup(new Blob([snapshot]), read);
  const plan = planMerge(before.items, incoming);
  return {
    plan,
    decide(choice) {
      return choice === 'merge' ? store.commit(before, plan.next) : store.state;
    },
  };
}

test('две независимые правки без fetch, отмена и повторный импорт после переименования', async t => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('Нет сети'); });
  const base = await encodeLibrary([original, extra]);
  const a = await profile(base);
  const b = await profile(base);
  await a.commit(a.state, replaceItem(a.state.items, a.state.items[0], left));
  await b.commit(b.state, replaceItem(b.state.items, b.state.items[0], right));
  const file = await encodeLibrary(b.state.items);
  const before = a.state;
  const first = await preview(a, file);
  const copy = {...right, name:'Дробь (2)'};
  assert.deepEqual(first.plan.additions, [{item:copy, renamedFrom:'Дробь'}]);
  assert.equal(first.plan.skipped, 1);
  await first.decide('cancel');
  assert.equal(a.state, before);
  const accepted = await preview(a, file);
  await accepted.decide('merge');
  assert.deepEqual(a.state.items, [copy, left, extra]);
  const again = await preview(a, file);
  assert.deepEqual(again.plan.next, [{...right, name:'Дробь (3)'}, copy, left, extra]);
  assert.equal(again.plan.skipped, 1);
  await again.decide();
  assert.deepEqual(a.state.items, [copy, left, extra]);
  assert.deepEqual(b.state.items, [right, extra]);
  assert.equal(network.mock.callCount(), 0);
});

test('удаление остаётся локальным, старый снимок восстанавливает запись и сохраняет правку', async () => {
  const backup = await encodeLibrary([original, extra]);
  const a = await profile(backup);
  const b = await profile(backup);
  await a.commit(a.state, a.state.items.slice(0, 1));
  const reduced = await encodeLibrary(a.state.items);
  const deletion = await preview(b, reduced);
  assert.deepEqual(deletion.plan.next, [original, extra]);
  const stale = await preview(a, backup);
  await a.commit(a.state, replaceItem(a.state.items, a.state.items[0], left));
  await assert.rejects(stale.decide('merge'), Conflict);
  const restore = await preview(a, backup);
  assert.deepEqual(a.state.items, [left]);
  await restore.decide('merge');
  const reopened = await profile(await encodeLibrary(a.state.items));
  assert.deepEqual(reopened.state.items, [{...original, name:'Дробь (2)'}, extra, left]);
  assert.equal(await encodeLibrary(b.state.items), backup);
});
