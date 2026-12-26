import test from 'node:test';
import assert from 'node:assert/strict';
import { createWordTools } from '../../src/word-tools/index.js';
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
