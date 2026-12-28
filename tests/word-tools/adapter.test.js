import test from 'node:test';
import assert from 'node:assert/strict';
import { createWordTools, validScheme, numberingPlan } from '../../src/word-tools/index.js';
import * as docx from '../../src/docx/index.js';
import { checkAdapter } from './adapter.mjs';

test('Поиск и план DOCX сверяют все четыре точных знаменателя с родным предпросмотром', () => checkAdapter(docx));

function snapshot(name = 'Задача.docx') {
  return {
    ok: true, name, token: 'origin',
    items: [{
      id: 'm1', ordinal: 1, omml: 'T', paragraph: 2, sectionId: 's1', section: 'Первый',
      slots: [{ key: 'm1.0', role: 'denominator', offset: 0, symbol: 'T' }],
    }],
    numbering: { targets: [{ target: 'm1', number: '1' }] },
  };
}

test('Схема, порядок формул и граница смены при добавлении', async () => {
  for (const side of ['left', 'right']) {
    assert.ok(validScheme('continuous.dot.' + side));
    for (const level of ['h1', 'h2']) for (const sep of ['dot', 'dash']) {
      assert.ok(validScheme([level, sep, side].join('.')));
    }
  }
  for (const value of [null, 1, [], ['h1.dot.left'], 'continuous.dash.left', 'h3.dot.right',
    'h1.dot.left\n', 'h2.dot.center', 'h1.dot.right.extra']) assert.ok(!validScheme(value));
  const data = snapshot();
  const base = data.items[0];
  data.items = [1, 1, 2, 2].map((chapter1, i) => ({
    ...base, id: 'm' + (i + 1), ordinal: i + 1, chapter1, chapter2: 0, slots: [],
    number: i === 1 ? null : String(i < 1 ? 1 : i),
  }));
  Object.assign(data.numbering, {
    scheme: 'continuous.dot.right', schemeError: '', conflicts: ['h1.dash.left'], selected: 'm2', placement: 'below',
    addError: '', updateError: '', targets: data.items.filter(x => x.number).map(x =>
      ({ target: x.id, number: x.number, expected: x.number })),
  });
  const writes = [];
  const client = createWordTools((action, payload) => {
    if (action === 'tools.scan') return data;
    writes.push({ action, payload });
    return { ok: true, changed: true };
  }, {});
  const scan = await client.refresh();
  assert.equal(numberingPlan(scan).proposed, '2');
  const plan = numberingPlan(scan, 'h1.dot.right');
  assert.ok(plan.changed);
  assert.deepEqual(plan.sample, ['1.1', '2.1', '2.2']);
  assert.equal(plan.proposed, '1.2');
  assert.ok(numberingPlan(scan, 'h2.dot.right').problem);
  assert.match(numberingPlan(scan, 'h1.dash.left').problem, /занято/);
  assert.equal(numberingPlan(scan).problem, '');
  await assert.rejects(client.update('h1.dash.left'), /занято/);
  await assert.rejects(client.number('h1.dot.right'));
  assert.equal(writes.length, 0);
  await client.refresh();
  await client.update('h1.dot.right');
  assert.deepEqual(writes, [{ action: 'tools.update', payload: { token: 'origin', scheme: 'h1.dot.right' } }]);
  data.numbering.targets = [];
  data.numbering.conflicts = [];
  for (const item of data.items) item.number = null;
  await client.refresh();
  await client.number('h1.dash.left');
  assert.equal(writes[1].payload.scheme, 'h1.dash.left');
});

const sampleMath = {
  searchOmml() { return [{ id: 'o.0', matched: 'T', role: 'denominator', canReplace: true }]; },
  planOmml() { return { total: 1, changes: [{ before: { mathml: 'T' }, after: { mathml: 'τ' } }], warnings: [] }; },
  applyOmml() { return 'τ'; },
};

function preview() {
  return { ok: true, plan: 'plan', count: 1, changes: [{ target: 'm1', before: 'T', after: 'τ' }] };
}

test('Снимок Word сохраняет имя без пути, управляющих символов и кодированных разделителей', async () => {
  for (const [value, expected] of [['Задача 4.docx', 'Задача 4.docx'], ['Документ1', 'Документ1'],
    ...['', ' ', null, '..', '/private/item', 'Z:\\folder\\item.docx', 'file:///A', 'a%2fb', 'a%255Cb',
      'A\u202eB.docx', 'x\nq', 'a'.repeat(256)].map(input => [input, 'Документ Word'])]) {
    const client = createWordTools(async () => snapshot(value), {});
    const result = await client.refresh();
    assert.equal(result.name, expected);
    assert.equal(client.snapshot.name, expected);
  }
});

test('Сброс между завершением чтения и публикацией не восстанавливает предыдущий документ', async () => {
  const wait = Promise.withResolvers();
  let step = 0;
  const client = createWordTools(() => ++step === 1 ? wait.promise : Promise.resolve(snapshot('Новый.docx')), {});
  const old = client.refresh();
  wait.resolve(snapshot('Прежний.docx'));
  queueMicrotask(client.reset);
  await assert.rejects(old, /изменился/);
  assert.equal(client.snapshot, null);
  assert.equal((await client.refresh()).name, 'Новый.docx');
});

test('Поздний предпросмотр не разрешает запись после отмены запроса', async () => {
  const wait = Promise.withResolvers();
  const client = createWordTools(action => action === 'tools.scan' ? snapshot() : wait.promise, sampleMath);
  await client.refresh();
  const pending = client.prepare(client.search({ symbol: 'T' }), 'τ');
  wait.resolve(preview());
  queueMicrotask(client.reset);
  await assert.rejects(pending, /изменился/);
  assert.equal(client.snapshot, null);
  await assert.rejects(client.apply({}), /изменился/);
});

test('После неоднозначной записи нужна ручная проверка в Word, повтор старой команды недоступен', async () => {
  for (const action of ['number', 'reference', 'apply', 'update']) {
    for (const result of [{ ok: true }, { ok: true, count: 2, changed: 1 }, null]) {
      let writes = 0;
      const client = createWordTools(name => {
        if (name === 'tools.scan') return snapshot();
        if (name === 'tools.prepare') return preview();
        writes++;
        if (!result) throw new Error('Внутренняя ошибка канала');
        return result;
      }, sampleMath);
      const state = await client.refresh();
      const arg = action === 'apply' ? await client.prepare(client.search({ symbol: 'T' }), 'τ') :
        action === 'reference' ? state.numbering.targets[0] : undefined;
      await assert.rejects(client[action](arg), /историю отмены.*верхняя команда.*FormulaWeave/);
      await assert.rejects(client[action](arg), /изменился/);
      assert.equal(writes, 1);
    }
  }
});

test('Устаревшее подтверждение правки, перехода или нумерации не показывает успех', async () => {
  for (const action of ['number', 'reference', 'goto', 'update', 'apply']) {
    const wait = Promise.withResolvers();
    const client = createWordTools(name => {
      if (name === 'tools.scan') return snapshot();
      if (name === 'tools.prepare') return preview();
      assert.equal(name, 'tools.' + action);
      return wait.promise;
    }, sampleMath);
    const state = await client.refresh();
    const args = { reference: state.numbering.targets[0], goto: state.items[0] };
    if (action === 'apply') args.apply = await client.prepare(client.search({ symbol: 'T' }), 'τ');
    const pending = client[action](args[action]);
    wait.resolve({ ok: true });
    queueMicrotask(client.reset);
    await assert.rejects(pending, /изменился|историю отмены/);
    assert.equal(client.snapshot, null);
  }
});

test('Word разрешает только текущую группу обозначений из последнего поиска', async () => {
  const data = snapshot();
  const first = data.items[0];
  data.items.push({ ...first, id: 'm2', sectionId: 's2', section: 'Второй',
    slots: [{ ...first.slots[0], key: 'm2.0' }] });
  let calls = 0;
  const client = createWordTools(action => {
    if (action === 'tools.scan') return data;
    calls++;
    return preview();
  }, {
    ...sampleMath,
    groupNotation: docx.groupNotation,
    searchOmml() {
      return [{ ...sampleMath.searchOmml()[0], shape: 'fraction', roles: ['denominator'],
        notation: { key: 'T', label: 'T', face: 'Курсив', alphabet: 'Латиница' } }];
    },
  });
  await client.refresh();
  const query = { notation: 'symbols' };
  const rows = client.search(query);
  const overview = client.chooseNotation(rows);
  assert.equal(overview.groups.length, 2);
  const [a, b] = overview.groups;
  const reject = selection => assert.rejects(client.prepare(selection, 'τ'), /изменился/);
  await reject([rows[0]]);
  await reject(overview.hits);
  const group = client.chooseNotation(rows, a.value).hits;
  await reject([group[0], rows[1]]);
  const plan = await client.prepare(group, 'τ');
  const other = client.chooseNotation(rows, b.value).hits;
  await assert.rejects(client.apply(plan), /изменился/);
  await reject(group);
  await reject([...group, ...other]);
  client.chooseNotation(rows);
  await reject(other);
  const again = client.chooseNotation(rows, a.value).hits;
  const next = client.search(query);
  assert.throws(() => client.chooseNotation(rows, a.value), /изменился/);
  await reject(again);
  await reject([next[0]]);
  const repeats = client.search({ notation: 'repeats' });
  const repeated = client.chooseNotation(repeats);
  await reject(client.chooseNotation(repeats, repeated.groups[0].value).hits);
  assert.equal(calls, 1);
});
