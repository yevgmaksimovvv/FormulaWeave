import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { demoDocx, openDocx } from '../../src/docx/index.js';
import { createDocxService, pageSize } from '../../src/docx/processor-entry.js';
import { basic, formula, p, run, sample } from './fixtures.js';

// Model the data passed between two isolated contexts, including on the local path.
function client(bytes = sample(), core) {
  const { execute } = createDocxService(core);
  let state;
  function send(type, args = {}) {
    const reply = execute(structuredClone({ type, documentId: state?.documentId, revision: state?.revision, ...args }));
    assert.deepEqual(reply, structuredClone(reply));
    if (['open', 'confirm', 'undo', 'redo'].includes(type)) state = reply;
    return structuredClone(reply);
  }
  function search(query) {
    const { searchId } = send('search', { query });
    return send('page', { searchId });
  }
  const opened = send('open', { bytes });
  return { send, search, opened };
}

const query = { symbol: 'x', role: 'numerator' };
const edit = (targetId, text = 'z') => ({ edits: [{ targetId, text }] });

test('одинаковые копии на ревизии 0 не принимают чужие совпадения и планы', () => {
  const bytes = sample();
  const a = client(bytes), b = client(bytes);
  const x = a.search(query), y = b.search(query);
  assert.notEqual(x.documentId, y.documentId);
  assert.equal(x.revision, y.revision);
  const targetId = x.groups[0][0].id;
  const { planId } = a.send('prepare', edit(targetId));
  assert.throws(() => b.send('prepare', edit(targetId)), /Совпадение/);
  const other = b.send('prepare', edit(y.groups[0][0].id));
  assert.throws(() => b.send('confirm', { planId }), /План/);
  assert.throws(() => b.send('confirm', { planId: other.planId, documentId: x.documentId }), /Документ/);
  assert.throws(() => b.send('cancel', { planId }), /План/);
  b.send('cancel', { planId: other.planId });
  assert.throws(() => b.send('confirm', { planId: other.planId }), /План/);
  assert.deepEqual(unzipSync(b.send('export').bytes), unzipSync(bytes));
  assert.equal(a.send('confirm', { planId }).revision, 1);
});

test('смена файла и новый поиск отзывают предыдущие страницы, цели и подтверждения', () => {
  const { send, search } = client();
  const { searchId, documentId, groups } = search(query);
  const targetId = groups[0][0].id;
  const { planId } = send('prepare', edit(targetId));
  assert.throws(() => send('open', { bytes: new Uint8Array(8) }), /ZIP/);
  assert.equal(send('page', { searchId, planId }).changes.length, 1);
  send('open', { bytes: sample() });
  assert.throws(() => send('search', { documentId, query }), /Документ/);
  const fresh = search(query);
  assert.throws(() => send('page', { searchId }), /Совпадение/);
  assert.throws(() => send('prepare', edit(targetId)), /Совпадение/);
  assert.throws(() => send('confirm', { planId }), /План/);
  const pending = send('prepare', edit(fresh.groups[0][0].id));
  search(query);
  assert.throws(() => send('page', { searchId: fresh.searchId }), /Совпадение/);
  assert.throws(() => send('confirm', { planId: pending.planId }), /План/);
});

test('подтверждение одноразовое, смена плана и переходы по истории отзывают прежние команды', () => {
  const { send, search } = client();
  const hit = search(query).groups[0][0];
  const first = send('prepare', edit(hit.id));
  const second = send('prepare', edit(hit.id, 'a'));
  assert.throws(() => send('confirm', { planId: first.planId }), /План/);
  second.change.after.omml = formula(run('K'));
  const current = send('confirm', { planId: second.planId });
  assert.equal(current.results.applied, 1);
  assert.equal(search({ symbol: 'a' }).groups.length, 1);
  assert.throws(() => send('confirm', { planId: second.planId }), /План/);
  assert.throws(() => send('confirm', { planId: first.planId, revision: first.revision }), /Документ/);
  assert.throws(() => send('export', { revision: 0 }), /Документ/);
  const pending = send('prepare', edit(search({ symbol: 'a' }).groups[0][0].id));
  assert.equal(send('undo').revision, 2);
  assert.equal(send('redo').revision, 3);
  assert.throws(() => send('confirm', { planId: pending.planId }), /План/);
  assert.throws(() => send('prepare', edit(hit.id)), /Совпадение/);
  assert.equal(openDocx(send('export').bytes).search({ symbol: 'a', role: 'numerator' }).length, 1);
});

test('привязка редактора переживает поиск, сохраняет область и истекает при правке', () => {
  const { send, search } = client();
  const [hit] = search({ role: 'numerator' }).groups[0];
  const { bindingId, omml } = send('bind', { targetId: hit.id, scope: 'fragment' });
  assert.match(omml, /x\+1/);
  search({ symbol: 'y' });
  const replacement = { bindingId, scope: 'fragment', omml: formula(run('k')) };
  assert.throws(() => send('prepare', { edits: [{ ...replacement, scope: 'formula' }] }), /Совпадение/);
  const plan = send('prepare', { edits: [replacement] });
  send('confirm', { planId: plan.planId });
  assert.throws(() => send('prepare', { edits: [replacement] }), /Совпадение/);
  assert.equal(search({ symbol: 'k', role: 'numerator' }).groups.length, 1);
  assert.equal(search({ symbol: 'y', role: 'denominator' }).groups.length, 1);
});

test('панель получает страницу, а предупреждения и число совпадений относятся ко всей группе', () => {
  const bytes = sample(basic.repeat(pageSize) + p(formula(run('x+x'))) + p('<w:fldSimple w:instr=" REF x ">' +
    formula(run('x')) + '</w:fldSimple>'));
  const { send, opened } = client(bytes, null);
  const summary = send('search', { query: { symbol: 'x' } });
  assert.equal(summary.groupCount, pageSize + 2);
  assert.equal(summary.matchCount, pageSize + 3);
  assert.equal(summary.available, pageSize + 2);
  const { searchId } = summary;
  const all = send('all', { searchId });
  assert.equal(all.targetIds.length, summary.available);
  const last = send('page', { searchId, page: 1 });
  assert.equal(last.groups.length, 2);
  assert.equal(last.groups[0].length, 2);
  const locked = last.groups[1][0];
  locked.canReplace = true;
  locked.readOnly = '';
  assert.throws(() => send('prepare', edit(locked.id)), /поле/);
  const plan = send('prepare', { edits: all.targetIds.map(targetId => ({ targetId, text: 'z' })) });
  assert.equal(plan.total, summary.available);
  assert.match(plan.warnings.join(' '), /MathML/);
  assert.doesNotMatch(JSON.stringify({ opened, summary, all, plan }), /<m:|<w:|bytes|objects/);
  const first = send('page', { searchId, planId: plan.planId });
  assert.equal(first.groups.length, pageSize);
  assert.equal(first.changes.length, pageSize);
  assert.doesNotMatch(JSON.stringify(first), /x\+x/);
  assert.throws(() => send('page', { searchId, page: 2 }), /Страница/);
  const next = send('confirm', { planId: plan.planId });
  const after = send('page', { searchId: next.results.searchId, page: 1 });
  assert.equal(after.changes[0].after.text, 'z+z');
  assert.equal(after.groups.length, 1);
  const saved = openDocx(send('export').bytes);
  assert.equal(saved.search({ symbol: 'z' }).length, plan.total);
  assert.equal(saved.search({ symbol: 'x' }).length, 1);
});

test('вложенная команда не меняет документ во время транзакции', () => {
  const { execute } = createDocxService();
  const { documentId, revision } = execute({ type: 'open', bytes: demoDocx() });
  const command = { type: 'search', documentId, revision };
  assert.throws(() => execute({ ...command, get query() {
    execute({ type: 'open', bytes: sample() });
    return {};
  } }), /Дождитесь/);
  assert.equal(execute({ ...command, query: { kind: 'formula' } }).groupCount, 6);
});

test('ошибка подготовки отзывает старый план, ограничения файла действуют и при выгрузке', () => {
  const { send, search } = client();
  const hit = search(query).groups[0][0];
  const { planId } = send('prepare', edit(hit.id));
  assert.throws(() => send('prepare', edit(hit.id, 'xy')), /один/);
  assert.throws(() => send('confirm', { planId }), /План/);
  const bytes = sample(basic, { related: [['settings', 'settings', '<w:trackRevisions/>']] });
  const doc = send('open', { bytes });
  assert.match(doc.readOnly, /исправлений/);
  const locked = search(query).groups[0][0];
  assert.equal(locked.canReplace, false);
  assert.throws(() => send('prepare', edit(locked.id)), /исправлений/);
  assert.throws(() => send('export'), /исправлений/);
});
