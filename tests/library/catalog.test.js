import assert from 'node:assert/strict';
import test from 'node:test';
import {parseFormula} from '../../src/core/index.js';
import {
  addItem, cleanName, decodeLibrary, encodeLibrary, limits, planMerge, readBackup, replaceItem, searchLibrary,
} from '../../src/library/catalog.js';
import {Conflict, createStore} from '../../src/library/storage.js';

const item = (name = 'Дробь', source = '  \\frac{x+1}{2}  ') =>
  ({name, format:'latex', source, variant:'bold', color:'#245BBC'});
const read = entry => parseFormula(entry.source, entry.format);

test('локальная копия переносит только исходник, имя, формат и оформление', async () => {
  const entries = [item('  Белая   дробь  '), item('Площадь', 'S=\\pi r^2')];
  const text = await encodeLibrary(entries);
  const loaded = await readBackup(new Blob([text]), read);
  assert.deepEqual(loaded, [item('Белая дробь'), entries[1]]);
  assert.equal(loaded[0].source, entries[0].source);
  assert.ok(Object.isFrozen(loaded[0]));
  assert.equal(await encodeLibrary(loaded), text);
  assert.deepEqual(searchLibrary(loaded, '  БЕЛАЯ   дРоБь '), [loaded[0]]);
  assert.deepEqual(searchLibrary(loaded, '\\PI'), [loaded[1]]);
  assert.deepEqual(searchLibrary(loaded, 'прямоугольник'), []);
  assert.throws(() => addItem(loaded, {...item('1'), context:'word.1'}));
  await assert.rejects(encodeLibrary([{...item(), tree:{type:'symbol', value:'z'}}]));
});

test('нормализация имени, запрет невидимых знаков и проверка актуальности записи', () => {
  for (const invalid of ['', ' ', null, 'x\n2', 'x\u202e1', 'A\u0000B', '\u200B', '\ud800', 'а'.repeat(73)]) {
    assert.throws(() => cleanName(invalid));
  }
  const current = addItem([], item('Тест １'));
  assert.throws(() => addItem(current, item('тест 1')), /занято/);
  const next = replaceItem(current, current[0], item('Тест １', 'a+1'));
  assert.equal(next[0].source, 'a+1');
  assert.equal(current[0].source, item().source);
  assert.throws(() => replaceItem(next, current[0], item()), /изменился/);
  assert.throws(() => addItem(next, item('Тест  1')), /занято/);
  assert.throws(() => addItem(next, {...item(), variant:'__proto__'}));
  assert.throws(() => addItem(next, {...item(), format:'html'}));
  assert.throws(() => addItem(next, {...item(), color:'url(example)'}));
});

test('слияние ничего не перезаписывает и резервирует имена всех входящих записей', () => {
  const old = [item('Корень', 'a'), item('Дробь')];
  const incoming = [item('корень', 'b'), item('Корень (2)', 'c'), item('дробь')];
  const {next, additions, skipped} = planMerge(old, incoming);
  assert.equal(skipped, 1);
  assert.deepEqual(next.map(x => x.name), ['корень (3)', 'Корень (2)', 'Корень', 'Дробь']);
  assert.equal(additions[0].renamedFrom, 'корень');
  assert.deepEqual(next.slice(2), old);
  assert.equal(incoming[0].name, 'корень');
  const long = item('я'.repeat(67) + '😀x');
  const plan = planMerge([long], [{...long, color:'#2441BB'}]);
  assert.equal(plan.next[0].name, 'я'.repeat(67) + ' (2)');
  assert.equal(plan.next[1].color, '#245BBC');
});

test('подмена, повторные ключи, несовместимая версия и посторонняя структура отклоняются', async () => {
  const text = await encodeLibrary([item('x:y"z', 'a:b')]);
  const file = JSON.parse(text);
  assert.equal((await decodeLibrary(text, read))[0].name, 'x:y"z');
  for (const bad of [
    '', '{', '[]', '{}', 'null', text.slice(0, -3),
    text.replace('a:b', 'z:b'),
    text.replace('a:b', 'a:b!'),
    text.replace('"version":', '"version":0, "version":'),
    text.replace('"source":', '"\\u0073ource":"other", "source":'),
    text.replace('"name":', '"__proto__":{}, "name":'),
    JSON.stringify({...file, version:2}), JSON.stringify({...file, application:'other'}),
    JSON.stringify({...file, items:[{...file.items[0], tree:{}}]}),
    JSON.stringify({...file, items:[{...file.items[0], context:'doc.1'}]}),
    JSON.stringify({...file, items:[{...file.items[0], color:['#245BBC']}]}),
  ]) await assert.rejects(decodeLibrary(bad, read), /[А-Яа-я]/);
  await assert.rejects(readBackup(new Blob([new Uint8Array([0xc3, 0x28])]), read), /UTF-8/);
  const oversized = {size:limits.bytes + 1, arrayBuffer() {assert.fail('Файл прочитан до проверки размера');}};
  await assert.rejects(readBackup(oversized, read), /2 МБ/);
  await assert.rejects(encodeLibrary([item('д'), item('Д')]), /занято/);
  await assert.rejects(encodeLibrary(Array.from({length:201}, (_, i) => item(String(i)))), /200/);
  await assert.rejects(encodeLibrary([item('а', 'x'.repeat(limits.source + 1))]), /262/);
});

test('даже файл с верной контрольной суммой требует успешного разбора всех формул', async () => {
  const text = await encodeLibrary([item('Первая'), item('Вторая', '\\frac{')]);
  await assert.rejects(decodeLibrary(text, read), /Вторая/);
  const xml = {...item('Повреждённая', '<!DOCTYPE math><math/>'), format:'mathml'};
  await assert.rejects(decodeLibrary(await encodeLibrary([xml]), read), /Повреждённая/);
});

test('транзакция фиксирует только просмотренную версию, конфликт разрешается перечитыванием', async () => {
  let disk;
  async function io(expected, next) {
    if (next === undefined) return disk;
    if (expected !== disk) throw new Conflict();
    disk = next;
  }
  const left = createStore(read, io);
  const right = createStore(read, io);
  await Promise.all([left.load(), right.load()]);
  const stale = left.state;
  await left.commit(stale, addItem([], item('Левая')));
  await assert.rejects(left.commit(stale, []), Conflict);
  await assert.rejects(right.commit(right.state, addItem([], item('Правая'))), Conflict);
  assert.equal(right.state.mode, 'stale');
  await assert.rejects(right.commit(right.state, []), Conflict);
  await right.load();
  assert.equal(right.state.items[0].name, 'Левая');
  await right.commit(right.state, addItem(right.state.items, item('Правая')));
  const reopened = createStore(read, io);
  assert.deepEqual((await reopened.load()).items.map(x => x.name), ['Правая', 'Левая']);
});

test('повреждённый профиль и отказ хранилища не маскируются успешной записью', async () => {
  let writes = 0;
  for (const transaction of [
    async () => { throw new Error('недоступно'); },
    async (before, next) => {if (next) writes++; return '{}';},
  ]) {
    const store = createStore(read, transaction);
    assert.equal((await store.load()).mode, 'memory');
    await store.commit(store.state, addItem([], item()));
    assert.equal(store.state.mode, 'memory');
    assert.match(store.state.message, /закрытия/);
    assert.equal(store.state.items[0].source, item().source);
  }
  assert.equal(writes, 0);

  const old = await encodeLibrary([item('Было')]);
  const blocked = createStore(read, async (before, next) => {
    if (next) throw new DOMException('Quota', 'QuotaExceededError');
    return old;
  });
  assert.equal((await blocked.load()).mode, 'local');
  const state = await blocked.commit(blocked.state, addItem(blocked.state.items, item('Стало')));
  assert.equal(state.mode, 'memory');
  assert.deepEqual(state.items.map(x => x.name), ['Стало', 'Было']);
});

test('файл может передать только отметку о риске без произвольного предупреждения', async () => {
  const checked = {...item(), review:true};
  assert.deepEqual(await decodeLibrary(await encodeLibrary([checked]), read), [checked]);
  assert.throws(() => addItem([], {...item(), review:'Произвольный текст'}));
  assert.throws(() => addItem([], {...item(), warnings:['Текст из документа']}));
  const plan = planMerge([item()], [checked]);
  assert.equal(plan.skipped, 0);
  assert.equal(plan.next[0].review, true);
  assert.equal(plan.next[1].review, undefined);
});
