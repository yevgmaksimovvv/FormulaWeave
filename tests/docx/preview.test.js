import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { unzipSync } from 'fflate';
import { openDocx } from '../../src/docx/index.js';
import { basic, formula, p, run, sample, xmlText } from './fixtures.js';

function prepare(doc, text = 'z') {
  return doc.plan(doc.search({ symbol: 'x' }).map(target => ({ target, text })));
}

test('проверенный результат используется один раз, упаковка заново читает XML', t => {
  const bytes = sample(basic.repeat(25));
  const doc = openDocx(bytes, null);
  const parser = t.mock.method(DOMParser.prototype, 'parseFromString');
  const plan = prepare(doc);
  assert.equal(parser.mock.callCount(), 1);
  doc.apply(plan);
  assert.equal(parser.mock.callCount(), 1);
  assert.throws(() => doc.apply(plan), /устарел/);
  const copy = doc.exportCopy();
  assert.ok(parser.mock.callCount() > 1);
  assert.equal(xmlText(copy), xmlText(bytes).replaceAll('>x+1<', '>z+1<'));
  doc.undo();
  assert.deepEqual(unzipSync(doc.exportCopy()), unzipSync(bytes));
  assert.throws(() => doc.apply(plan), /устарел/);
  doc.redo();
  assert.deepEqual(unzipSync(doc.exportCopy()), unzipSync(copy));
});

for (const reason of ['новый план', 'таймер', 'задержка таймера', 'размер XML']) {
  test('повторная проверка по исходным позициям, причина — ' + reason, t => {
    let time = 0;
    t.mock.method(performance, 'now', () => time);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const body = reason === 'размер XML' ? p('<w:r><w:t>' + 'a'.repeat(1024 * 1024) + '</w:t></w:r>') : '';
    const bytes = sample(body + basic);
    const doc = openDocx(bytes, null);
    const plan = prepare(doc);
    if (reason === 'новый план') prepare(doc, 'u');
    if (reason === 'таймер') t.mock.timers.tick(30_000);
    if (reason === 'задержка таймера') time = 30_001;
    const parser = t.mock.method(DOMParser.prototype, 'parseFromString');
    doc.apply(plan);
    assert.equal(parser.mock.callCount(), 1);
    assert.equal(xmlText(doc.exportCopy()), xmlText(bytes).replace('>x+1<', '>z+1<'));
  });
}

test('расхождение с предпросмотром при пересчёте останавливает всю группу', t => {
  const bytes = sample(basic.repeat(2));
  const doc = openDocx(bytes, null);
  const plan = prepare(doc);
  const other = prepare(doc, 'u');
  const serialize = XMLSerializer.prototype.serializeToString;
  const mock = t.mock.method(XMLSerializer.prototype, 'serializeToString', function (...args) {
    return serialize.apply(this, args).replace('>z+1<', '>k+1<');
  });
  assert.throws(() => doc.apply(plan), /отличается от предпросмотра/);
  mock.mock.restore();
  assert.equal(doc.revision, 0);
  assert.equal(doc.canUndo, false);
  assert.deepEqual(unzipSync(doc.exportCopy()), unzipSync(bytes));
  doc.apply(other);
  assert.throws(() => doc.apply(plan), /устарел/);
  assert.equal(doc.search({ symbol: 'u' }).length, 2);
});

test('при превышении бюджета сравнений не остаётся частичного плана', () => {
  const bytes = sample(basic.repeat(10));
  const doc = openDocx(bytes, {
    parseFormula: () => ({ tree: {}, warnings: [] }),
    serializeFormula: () => ({ text: 'a'.repeat(1024 * 1024), warnings: [] }),
  });
  assert.throws(() => prepare(doc), /Предпросмотр слишком велик/);
  assert.equal(doc.revision, 0);
  assert.deepEqual(unzipSync(doc.exportCopy()), unzipSync(bytes));
});

test('бюджет учитывает предупреждения каждой формулы даже при ошибке записи MathML', () => {
  const bytes = sample(basic.repeat(8));
  const warning = 'a'.repeat(1024 * 1024);
  const doc = openDocx(bytes, {
    parseFormula: () => ({ tree: {}, warnings: [warning] }),
    serializeFormula() { throw Error('Ошибка записи MathML'); },
  });
  const edits = doc.search({ symbol: 'x' }).map(target => ({ target, text: 'z' }));
  assert.equal(doc.plan(edits.slice(0, -1)).total, 7);
  assert.throws(() => doc.plan(edits), /Предпросмотр слишком велик/);
  assert.equal(doc.revision, 0);
  assert.deepEqual(unzipSync(doc.exportCopy()), unzipSync(bytes));
});

test('повреждённая замена в конце группы оставляет документ целым', () => {
  const bytes = sample(basic.repeat(25));
  const doc = openDocx(bytes);
  const edits = doc.search({ role: 'numerator' }).map(target =>
    ({ target, scope: 'fragment', omml: formula(run('x')) }));
  edits.at(-1).omml = formula('<m:f><m:num>' + run('x') + '</m:num></m:f>');
  assert.throws(() => doc.plan(edits), /повреждённая структура/);
  assert.equal(doc.revision, 0);
  assert.deepEqual(unzipSync(doc.exportCopy()), unzipSync(bytes));
});
