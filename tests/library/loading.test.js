import assert from 'node:assert/strict';
import test from 'node:test';
import {decodeLibrary, encodeLibrary, readBackup} from '../../src/library/catalog.js';
import {Conflict, createStore} from '../../src/library/storage.js';
import {createFormatting} from '../../src/library/format.js';
import {makeDraft} from '../../src/ui/model.js';
import {expressions} from './profiles.mjs';

const read = createFormatting({}, makeDraft).read;

function scheduler(t, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis,'scheduler');
  Object.defineProperty(globalThis,'scheduler',{value,configurable:true});
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis,'scheduler',descriptor);
    else delete globalThis.scheduler;
  });
}

test('контрольная сумма проверяется до первой формулы, порции сохраняют порядок и атомарность', async t => {
  const items = expressions(9);
  const text = await encodeLibrary(items);
  const seen = [], chunks = [];
  let tick = 0;
  t.mock.method(performance,'now',() => tick);
  scheduler(t, {postTask(task, options) {
    chunks.push([seen.length,options.priority]);
    return Promise.resolve().then(task);
  }});
  const check = (item, index) => {
    seen.push([item.name,index]);
    tick += 3;
    read(item);
  };
  await assert.rejects(decodeLibrary(text.replace('Пример 1','Другой'),check),/сумма/);
  assert.deepEqual(seen, []);
  assert.deepEqual(chunks, []);
  assert.deepEqual(await decodeLibrary(text,check), items);
  assert.deepEqual(seen, items.map((item,index) => [item.name,index]));
  assert.deepEqual(chunks, [2,4,6,8].map(n => [n,'background']));
});

test('при грубых показаниях часов браузер получает управление между записями', async t => {
  const items = expressions(70);
  const text = await encodeLibrary(items);
  t.mock.method(performance,'now',() => 0);
  let count = 0;
  const yielded = [];
  scheduler(t, {postTask(task) {
    yielded.push(count);
    return Promise.resolve().then(task);
  }});
  assert.deepEqual(await decodeLibrary(text, () => count++), items);
  assert.deepEqual(yielded,[32,64]);
  assert.equal(count,items.length);
});

for (const [label, provider] of [
  ['нет API', undefined],
  ['синхронный отказ', {postTask() {throw Error();}}],
  ['отклонённое задание', {postTask() {return Promise.reject(Error());}}],
  ['фоновая очередь не запущена', {postTask() {return new Promise(() => {});}}],
]) {
  test('резервный таймер завершает проверку ровно один раз, ' + label, async t => {
    scheduler(t, provider);
    const items = expressions(33);
    const seen = [];
    const result = await decodeLibrary(await encodeLibrary(items), item => seen.push(item));
    assert.deepEqual(result,items);
    assert.deepEqual(seen,items);
  });
}

test('последняя повреждённая запись отклоняет весь профиль без записи на диск', async t => {
  const items = expressions(200);
  items.at(-1).source = '\\href{https://example.invalid}{x}';
  const raw = await encodeLibrary(items);
  let calls = 0, writes = 0;
  const store = createStore(item => { calls++; read(item); }, async (_, next) => {
    if (next !== undefined) writes++;
    return raw;
  });
  const snapshots = [];
  scheduler(t, {postTask(task) {
    snapshots.push([store.state.mode,store.state.items.length]);
    return Promise.resolve().then(task);
  }});
  const result = await store.load();
  assert.ok(snapshots.length);
  assert.ok(snapshots.every(([mode,length]) => mode === 'loading' && !length));
  assert.equal(calls,200);
  assert.equal(writes,0);
  assert.equal(result.mode,'memory');
  assert.deepEqual(result.items,[]);
  assert.doesNotMatch(result.message,/Пример|href|example/);
});

test('изменение во втором окне требует повторного чтения и не публикует старый снимок', async t => {
  const initial = await encodeLibrary(expressions(80));
  const next = await encodeLibrary(expressions(3));
  let contents = initial;
  const store = createStore(read,async () => contents);
  const suspended = Promise.withResolvers();
  let resume;
  scheduler(t, {postTask(task) {
    if (resume) return Promise.resolve().then(task);
    resume=task;
    suspended.resolve();
    return new Promise(() => {});
  }});
  const reading = store.load();
  await suspended.promise;
  assert.equal(store.state.mode,'loading');
  await assert.rejects(store.load(),Conflict);
  await assert.rejects(store.commit(store.state,[]),Conflict);
  contents = next;
  resume();
  assert.equal((await reading).mode,'stale');
  assert.deepEqual(store.state.items,[]);
  await assert.rejects(store.commit(store.state,[]),Conflict);
  assert.deepEqual((await store.load()).items,expressions(3));
});

test('отмена импорта останавливает разбор перед следующей порцией', async t => {
  const controller = new AbortController();
  const file = new Blob([await encodeLibrary(expressions(100))]);
  let checks = 0;
  t.mock.method(performance,'now',() => 0);
  scheduler(t, {postTask(task) {
    controller.abort();
    return Promise.resolve().then(task);
  }});
  await assert.rejects(readBackup(file,() => checks++,controller.signal),{name:'AbortError'});
  assert.equal(checks,32);
});
