import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync } from 'fflate';
import * as core from '../../src/core/index.js';
import { groupNotation } from '../../src/docx/notation-groups.js';
import { demoDocx, openDocx, searchOmml } from '../../src/docx/index.js';
import { createDocxService, pageSize } from '../../src/docx/processor-entry.js';
import { basic, formula, fraction, p, run, sample } from './fixtures.js';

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

test('ошибка MathML на последней странице сохраняет предупреждение чтения в плане и сравнении', () => {
  const bytes = sample(basic.repeat(pageSize) + p(formula(run('x+777'))));
  let lastBefore;
  const { send } = client(bytes, {
    parseFormula(source, format) {
      const read = core.parseFormula(source, format);
      if (!source.includes('x+777')) return read;
      lastBefore = read.tree;
      return { ...read, warnings: ['read-last-warning'] };
    },
    serializeFormula(tree, format) {
      if (format === 'mathml' && tree === lastBefore) throw Error('Ошибка записи MathML');
      return core.serializeFormula(tree, format);
    },
  });
  const { searchId } = send('search', { query: { symbol: 'x' } });
  const { targetIds } = send('all', { searchId });
  const edits = targetIds.map(targetId => ({ targetId, text: 'z' }));
  const { planId, warnings } = send('prepare', { edits });
  const expected = ['read-last-warning', 'Предпросмотр недоступен. Проверьте исходную разметку формулы.'];
  assert.deepEqual(warnings, expected);
  const [last] = send('page', { searchId, planId, page: 1 }).changes;
  assert.deepEqual(last.before.warnings, expected);
  assert.equal(last.before.mathml, null);
  assert.deepEqual(last.after.warnings, []);
  assert.match(last.after.mathml, />z</);
});

test('до показа последней страницы видны предупреждения чтения и записи, отмена отзывает всю группу', () => {
  const bytes = sample(basic.repeat(pageSize) + p(formula(run('x+777'))));
  const { send } = client(bytes, {
    parseFormula(source, format) {
      const read = core.parseFormula(source, format);
      if (source.includes('x+777')) return { ...read, warnings: ['До замены'] };
      return read;
    },
    serializeFormula(tree, format) {
      const output = core.serializeFormula(tree, format);
      if (format === 'mathml' && output.text.includes('777') && output.text.includes('>z<'))
        return { ...output, warnings: ['После замены'] };
      return output;
    },
  });
  const { searchId } = send('search', { query: { symbol: 'x' } });
  const { targetIds } = send('all', { searchId });
  const edits = targetIds.map(targetId => ({ targetId, text: 'z' }));
  const first = send('prepare', { edits });
  assert.deepEqual(first.warnings, ['До замены', 'После замены']);
  const { planId, warnings } = send('prepare', { edits: edits.slice(0, -1) });
  assert.deepEqual(warnings, []);
  assert.throws(() => send('confirm', { planId: first.planId }), /План/);
  assert.deepEqual(send('page', { searchId, planId, page: 1 }).changes, []);
  send('cancel', { planId });
  assert.throws(() => send('confirm', { planId }), /План/);
  assert.deepEqual(unzipSync(send('export').bytes), unzipSync(bytes));
  const pending = send('prepare', { edits });
  const last = send('page', { searchId, planId: pending.planId, page: 1 }).changes;
  assert.deepEqual(last[0].before.warnings, ['До замены']);
  assert.deepEqual(last[0].after.warnings, ['После замены']);
  const applied = send('confirm', { planId: pending.planId });
  assert.deepEqual(send('page', { searchId: applied.results.searchId, page: 1 }).changes, last);
  send('undo');
  assert.deepEqual(unzipSync(send('export').bytes), unzipSync(bytes));
  const again = send('redo');
  assert.deepEqual(send('page', { searchId: again.results.searchId, page: 1 }).changes, last);
});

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
  const saved = a.send('confirm', { planId });
  assert.equal(saved.revision, 1);
  assert.equal(saved.changedFormulas, 1);
  assert.deepEqual(unzipSync(b.send('export').bytes), unzipSync(bytes));
  assert.equal(a.send('undo').changedFormulas, 0);
  assert.equal(a.send('redo').changedFormulas, 1);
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
  assert.equal(plan.affectedFormulas, pageSize + 1);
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
  assert.equal(next.changedFormulas, pageSize + 1);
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

test('план редактора не объединяет привязку в таблице с результатом поиска в сноске', () => {
  const table = '<w:tbl><w:tr><w:tc>' + basic + '</w:tc></w:tr></w:tbl>';
  const notes = '<w:footnote w:id="7">' + basic + '</w:footnote>';
  const bytes = sample(table, { related: [['footnotes', 'footnotes', notes]] });
  const { send, search } = client(bytes);
  const [cell] = search({ place: 'table', role: 'denominator' }).groups[0];
  const { bindingId } = send('bind', { targetId: cell.id, scope: 'fragment' });
  const note = search({ story: 'footnote', symbol: 'y' });
  assert.equal(note.groups.length, 1);
  const bound = { bindingId, scope: 'fragment', omml: formula(run('k')) };
  const symbol = { targetId: note.groups[0][0].id, text: 'z' };
  for (const edits of [[bound, symbol], [symbol, bound], [bound, bound]]) {
    assert.throws(() => send('prepare', { edits }), /одну правку/);
  }
  assert.deepEqual(unzipSync(send('export').bytes), unzipSync(bytes));
  const plan = send('prepare', { edits: [bound] });
  assert.equal(plan.total, 1);
  assert.equal(plan.change.objectId, cell.objectId);
  assert.match(plan.change.before.omml, />y</);
  assert.match(plan.change.after.omml, />k</);
  assert.equal(send('confirm', { planId: plan.planId }).results.applied, 1);
  const saved = openDocx(send('export').bytes);
  assert.equal(saved.search({ place: 'table', role: 'denominator', symbol: 'k' }).length, 1);
  assert.equal(saved.search({ story: 'footnote', role: 'denominator', symbol: 'y' }).length, 1);
});

test('новая привязка отзывает план прежней формулы и сохраняет независимый план замены символов', () => {
  const bytes = sample(basic.repeat(2));
  const { send, search } = client(bytes);
  const { searchId, groups } = search({ symbol: 'y', role: 'denominator' });
  const [a, b] = groups.flat();
  const scope = 'fragment';
  const { bindingId } = send('bind', { targetId: a.id, scope });
  const bound = { bindingId, scope, omml: formula(run('k')) };
  const { planId } = send('prepare', { edits: [bound] });
  send('bind', { targetId: b.id, scope });
  assert.throws(() => send('confirm', { planId }), /План/);
  assert.throws(() => send('page', { searchId, planId }), /План/);
  assert.throws(() => send('prepare', { edits: [bound] }), /Совпадение/);
  assert.deepEqual(unzipSync(send('export').bytes), unzipSync(bytes));
  const edits = [a, b].map(hit => ({ targetId: hit.id, text: 'z' }));
  const batch = send('prepare', { edits });
  send('bind', { targetId: a.id, scope: 'formula' });
  assert.equal(send('page', { searchId, planId: batch.planId }).changes.length, 2);
  assert.equal(send('confirm', { planId: batch.planId }).results.applied, 2);
  assert.equal(search({ symbol: 'z', role: 'denominator' }).groups.length, 2);
});

test('совпадение в числителе разрешает только знак, структурная замена требует точной привязки', () => {
  const bytes = sample();
  const { send, search } = client(bytes);
  const [hit] = search({ symbol: 'y', role: 'denominator' }).groups[0];
  const [num] = search(query).groups[0];
  const omml = formula(run('k'));
  for (const scope of ['formula', 'fragment', 'symbol', undefined]) {
    assert.throws(() => send('prepare', { edits: [{ targetId: num.id, scope, omml }] }), /символ/);
  }
  const { bindingId } = send('bind', { targetId: num.id, scope: 'formula' });
  const bound = { bindingId, scope: 'formula', omml };
  for (const invalid of [
    { ...bound, targetId: hit.id }, { ...bound, targetId: num.id }, { ...bound, text: 'z' },
    { ...bound, scope: 'fragment' }, { ...bound, scope: undefined }, { bindingId, scope: 'symbol', text: 'z' },
  ]) assert.throws(() => send('prepare', { edits: [invalid] }));
  assert.deepEqual(unzipSync(send('export').bytes), unzipSync(bytes));
  const plan = send('prepare', { edits: [bound] });
  send('confirm', { planId: plan.planId });
  assert.equal(search({ symbol: 'k' }).groups.length, 1);
  assert.equal(search({ role: 'denominator' }).groups.length, 0);
});

test('редактор получает копию защищённой формулы для просмотра, привязка не снимает запрет записи', () => {
  const bytes = sample(p('<w:fldSimple w:instr=" REF Source ">' + formula(run('x')) + '</w:fldSimple>'));
  const { send, search } = client(bytes);
  const [hit] = search({ symbol: 'x' }).groups[0];
  const scope = 'formula';
  const { bindingId, restriction } = send('bind', { targetId: hit.id, scope });
  assert.match(restriction, /поле/);
  const edits = [{ bindingId, scope, omml: formula(run('z')) }];
  assert.throws(() => send('prepare', { edits }), /поле/);
  assert.deepEqual(unzipSync(send('export').bytes), unzipSync(bytes));
});

test('Оформление сохраняет смысловые различия внутри формулы и вид операции при повторе', () => {
  const rgb = color => '<m:r><w:rPr><w:color w:val="' + color + '"/></w:rPr><m:t>x</m:t></m:r>';
  const green = rgb('008800');
  const red = rgb('AA2233');
  const bytes = sample([green + red, red + run('x'), green, red].map(value => p(formula(value))).join(''));
  const { send } = client(bytes, core);
  const color = '#123456';
  const { searchId, available } = send('search', { query: { style: color } });
  assert.equal(available, 2);
  const { groups } = send('page', { searchId });
  for (const [hit] of groups.slice(0, 2)) {
    assert.match(hit.style.reason, /Разные цвета/);
    assert.throws(() => send('prepare', { edits: [{ targetId: hit.id, scope:'style', color }] }));
  }
  const { targetIds } = send('all', { searchId });
  assert.deepEqual(targetIds, groups.slice(2).map(([row]) => row.id));
  const edits = targetIds.map(targetId => ({ targetId, scope: 'style', color }));
  const { planId } = send('prepare', { edits });
  assert.equal(send('confirm', { planId }).results.styled, true);
  send('undo');
  send('search', { query: { symbol:'x' } });
  const result = send('redo');
  assert.equal(result.results.styled, true);
  assert.equal(result.results.applied, 2);
});

test('Обозначения разделяют алфавиты, начертания, роли и одноимённые главы', () => {
  const head = p('<w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>Расчёты</w:t></w:r>');
  const vector = '<m:acc><m:accPr><m:chr m:val="⃗"/></m:accPr><m:e>' + run('T') + '</m:e></m:acc>';
  const bold = '<m:r><m:rPr><m:sty m:val="b"/></m:rPr><m:t>T</m:t></m:r>';
  const body = [run('T'), run('Т'), run('τ'), vector, bold].map(v=>p(formula(v))).join('') +
    p(formula(fraction(run('T'),run('T'))));
  const bytes = sample(head + body + head + p(formula(run('T'))));
  const { send } = client(bytes,core);
  const query = { notation:'symbols' };
  const all = send('search',{query});
  const groups = all.notationGroups;
  assert.equal(groups.length,8);
  assert.equal(all.available,0);
  assert.throws(()=>send('all',{searchId:all.searchId}));
  for (const word of ['Латиница','Кириллица','Греческий','Вектор','Полужирное','Числитель','Знаменатель'])
    assert.ok(groups.some(g=>g.label.includes(word)),word);
  const older=groups.find(g=>g.label.includes('Знаменатель')).value;
  assert.throws(()=>send('search',{query:{...query,notationGroup:older,role:'numerator'}}));
  const latest=send('search',{query}).notationGroups;
  const picked=latest.find(g=>g.label.includes('Знаменатель')).value;
  assert.notEqual(picked,older);
  const { searchId }=send('search',{query:{...query,notationGroup:picked}});
  const { targetIds }=send('all',{searchId});
  assert.equal(targetIds.length,1);
  const { planId }=send('prepare',edit(targetIds[0],'τ'));
  send('search',{query:{notation:'repeats'}});
  assert.throws(()=>send('confirm',{planId}));
  assert.deepEqual(unzipSync(send('export').bytes),unzipSync(bytes));
});

test('В повторах значимы границы чисел, порядок аргументов и роли', () => {
  const body = ['1 2','12','12 ','x','y'].map(n=>p(formula(fraction(run(n),run('T'))))).join('');
  const { send }=client(sample(body),core);
  const found=send('search',{query:{notation:'repeats'}});
  assert.equal(found.matchCount,2);
  assert.equal(found.notationGroups.length,1);
  const hit=send('page',{searchId:found.searchId}).groups[0][0];
  assert.throws(()=>send('prepare',edit(hit.id)));
  assert.throws(()=>send('bind',{targetId:hit.id,scope:'formula'}));
});

const bold = text => '<m:r><m:rPr><m:sty m:val="b"/></m:rPr><m:t>' + text + '</m:t></m:r>';

test('Граница слова или числа сохраняется при смене начертания', () => {
  function key(num) {
    const hits = searchOmml(formula(fraction(num, run('x'))), { notation: 'repeats' });
    assert.equal(hits.length, 1);
    return hits[0].notation.key;
  }
  for (const [a,b] of [['1','2'], ['x','y']]) {
    const separated = key(run(a + ' ') + bold(b));
    assert.notEqual(separated, key(run(a) + bold(b)));
    assert.equal(separated, key(run(a) + bold(' ' + b)));
    assert.equal(separated, key(run(a + '  ') + bold(' ' + b)));
    assert.notEqual(key(run(a) + bold(' ') + run(b)), key(run(a + b)));
    assert.equal(key(run(a + ' + ') + bold(b)), key(run(a + '+') + bold(b)));
  }
});

test('Тип контейнера, знак и положение различают группы и их подписи', () => {
  const base = '<m:e>' + run('T') + '</m:e>';
  function group(chr, pos) {
    return '<m:groupChr><m:groupChrPr><m:chr m:val="' + chr +
      '"/><m:pos m:val="' + pos + '"/></m:groupChrPr>' + base + '</m:groupChr>';
  }
  const cases = [
    group('→','top'), group('←','top'), group('→','bot'),
    '<m:bar><m:barPr><m:pos m:val="top"/></m:barPr>' + base + '</m:bar>',
    '<m:sSub>' + base + '<m:sub>' + run('i') + '</m:sub></m:sSub>',
    '<m:sSup>' + base + '<m:sup>' + run('2') + '</m:sup></m:sSup>',
  ];
  const hits = searchOmml(formula(cases.join('') + cases[0]), { notation: 'symbols', symbol: 'T' });
  assert.equal(hits.length, cases.length + 1);
  assert.equal(new Set(hits.map(h => h.notation.key)).size, cases.length);
  assert.equal(new Set(hits.map(h => h.notation.face)).size, cases.length);
  const { groups } = groupNotation(hits, 'symbols');
  assert.equal(groups.length, cases.length);
  assert.equal(groupNotation(hits, 'symbols', groups[0].value).hits.length, 2);
});
