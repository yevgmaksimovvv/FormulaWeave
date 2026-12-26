import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, unzipSync } from 'fflate';
import { demoDocx, openDocx, searchOmml, planOmml, applyOmml } from '../../src/docx/index.js';
import { basic, formula, fraction, main, modify, p, run, sample, xmlText } from './fixtures.js';

test('одинаковые заголовки, четыре знаменателя, проверенные поля, отмена и повтор', () => {
  const source = demoDocx();
  const original = source.slice();
  const session = openDocx(source);
  const [first, second] = session.sections;
  assert.equal(first.title, second.title);
  assert.notEqual(first.id, second.id);
  assert.equal(session.search({ kind: 'formula' }).length, 6);
  assert.equal(session.search({ field: 'SEQ' }).length, 6);
  assert.equal(session.search({ field: 'REF' })[0].value, '1');
  const q = { role: 'denominator', symbol: 'T' };
  const hits = session.search({ ...q, sectionId: first.id });
  assert.deepEqual(hits.map(item => item.number), ['1', '2', '3', '4']);
  assert.ok(hits.every(item => item.context && item.canReplace));
  assert.equal(session.search({ ...q, sectionId: second.id }).length, 1);
  assert.equal(session.search({ ...q, within: true }).length, 6);
  assert.equal(session.search({ symbol: 'T', role: 'subscript' }).length, 1);
  assert.equal(session.search({ number: 4, place: 'table', column: 1 })[0].row, 1);
  const plan = session.plan(hits.map(target => ({ target, text: 'τ' })));
  assert.equal(plan.total, 4);
  assert.equal(plan.changes.length, 4);
  assert.ok(plan.changes.every(c => c.before.omml.includes('>T<') && c.after.omml.includes('>τ<')));
  assert.equal(session.dirty, false);
  session.apply(plan);
  assert.equal(session.dirty, true);
  assert.equal(session.canUndo, true);
  assert.throws(() => session.apply(plan), /устарел/);
  const copy = session.exportCopy();
  assert.deepEqual(source, original);
  const expected = xmlText(source).replace(/<m:den><m:r><m:t>T(?=<)/g, (s, i) =>
    i < xmlText(source).indexOf('Температуру') ? s.slice(0, -1) + 'τ' : s);
  assert.equal(xmlText(copy), expected);
  assert.deepEqual(openDocx(copy).search(q).map(hit => hit.number), ['5']);
  session.undo();
  assert.equal(session.dirty, false);
  assert.equal(session.canRedo, true);
  assert.deepEqual(unzipSync(session.exportCopy()), unzipSync(original));
  assert.throws(() => session.plan([{ target: hits[0], text: 'λ' }]), /устарело/);
  session.redo();
  assert.equal(xmlText(session.exportCopy()), expected);
  session.undo();
  session.apply(session.plan([{ target: session.search(q)[2], text: 'U' }]));
  assert.equal(session.canRedo, false);
  assert.equal(session.search({ symbol: 'U' })[0].number, '3');
});

test('выбранные позиции в одном m:t, сущности, неразрывные слова и похожие буквы', () => {
  const runText = 'x+&#120;+x+х+𝑥+ax+xx+x1+x&#x301;+x';
  const input = formula(run(runText) + run('yz') + run('+x'));
  const hits = searchOmml(input, { symbol: 'x' });
  assert.equal(hits.length, 4);
  assert.equal(searchOmml(input, { symbol: 'x', includeSkipped: true }).filter(x => x.readOnly).length, 6);
  const similar = searchOmml(input, { symbol: 'x', similar: true });
  assert.equal(similar.length, 5);
  assert.equal(similar.find(x => x.matched === '𝑥').canReplace, false);
  const changes = [{ target: hits[1], text: 'α' }, { target: hits[3], text: '𝑦' }];
  const plan = planOmml(input, changes);
  assert.equal(plan.changes.length, 1);
  assert.equal(applyOmml(input, plan), input.replace('&#120;', 'α').replace('+x</m:t></m:r></m:oMath>', '+𝑦</m:t></m:r></m:oMath>'));
  assert.throws(() => applyOmml(input.replace('x+', 'z+'), plan), /устарел/);
  assert.throws(() => planOmml(input, [{ target: hits[0], text: 'xy' }]), /один/);
  assert.throws(() => planOmml(input, [changes[0], changes[0]]), /пересекаются/);
  assert.throws(() => planOmml(input, [{ target: { ...hits[0] }, text: 'y' }]), /устарело/);
  assert.throws(() => planOmml(input, [{ target: similar.find(h => h.readOnly), text: 'y' }]), /нормализации/);
});

test('структура, точная роль и разрешённые вложения', () => {
  const sub = `<m:sSub><m:e>${run('a')}</m:e><m:sub>${run('x')}</m:sub></m:sSub>`;
  const root = `<m:rad><m:deg>${run('3')}</m:deg><m:e>${run('x')}</m:e></m:rad>`;
  const input = formula(fraction(root, sub) + run('+x'));
  const q = { symbol: 'x' };
  assert.deepEqual(searchOmml(input, q).map(h => h.role), ['radicand', 'subscript', 'formula']);
  assert.equal(searchOmml(input, { ...q, shape: 'root' }).length, 1);
  assert.equal(searchOmml(input, { ...q, role: 'denominator' }).length, 0);
  assert.deepEqual(searchOmml(input, { ...q, role: 'denominator', within: true })[0].roles,
    ['denominator', 'subscript']);
  assert.equal(searchOmml(input, { role: 'degree' })[0].matched, '3');
  assert.equal(searchOmml(input, { shape: 'script' })[0].matched, 'ax');
  assert.equal(searchOmml(input, { text: 'ax' }).length, 1);
});

test('неизвестные байты, оформление, BOM, CRLF и соседний XML не изменяются', () => {
  const bytes = Uint8Array.of(0, 5, 245, 255);
  const xml = `<other note="&lt;"/>`;
  const raw = sample(basic, { extra: { 'assets/private.bin': bytes, 'custom/item.xml': strToU8(xml) } });
  const doc = modify(raw, main, text => '\ufeff' + text.replace('<w:p>', '<w:p>\r\n<!-- x+1 -->')
    .replace('<m:t>x+1', '<m:t xml:space="preserve">&#x78;+1'));
  const session = openDocx(doc);
  const hit = session.search({ symbol: 'x' })[0];
  const before = unzipSync(doc);
  doc.fill(0);
  session.apply(session.plan([{ target: hit, text: 'z' }]));
  const after = unzipSync(session.exportCopy());
  before[main] = strToU8(new TextDecoder('utf-8', { ignoreBOM: true }).decode(before[main]).replace('&#x78;', 'z'));
  assert.deepEqual(after, before);
});

test('план не смешивает две копии, ошибочная группа не изменяет состояние', () => {
  const one = openDocx(sample());
  const two = openDocx(sample());
  const target = one.search({ symbol: 'x' })[0];
  const edit = { target, text: 'y' };
  assert.throws(() => two.plan([edit]), /устарело/);
  assert.throws(() => one.plan([edit, { target: two.search()[0], text: 'x' }]), /устарело/);
  const plan = one.plan([edit]);
  assert.throws(() => two.apply(plan), /устарел/);
  assert.throws(() => one.apply({ ...plan }), /устарел/);
  assert.throws(() => { plan.changes[0].after.omml = 'a'; }, TypeError);
  assert.equal(one.revision, 0);
  assert.equal(one.dirty, false);
});

test('необычный префикс, заголовок через базовый стиль и новый физический раздел', () => {
  const styles = '<w:style w:type="paragraph" w:styleId="base"><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="chapter"><w:basedOn w:val="base"/></w:style>';
  const heading = p('<w:pPr><w:pStyle w:val="chapter"/></w:pPr><w:r><w:t>Ось</w:t></w:r>');
  const doc = sample(heading + basic + p('<w:pPr><w:sectPr/></w:pPr>') + basic, {
    related: [['styles', 'styles', styles]],
  });
  const input = modify(doc, main, text => text.replaceAll('m:', 'om:').replaceAll('xmlns:m=', 'xmlns:om='));
  const session = openDocx(input);
  assert.equal(session.sections[0].title, 'Ось');
  assert.equal(session.sections[0].level, 2);
  assert.equal(session.sections.length, 2);
  session.apply(session.plan([{ target: session.search({ symbol: 'y' })[0], text: 'β' }]));
  assert.equal(xmlText(session.exportCopy()), xmlText(input).replace('>y<', '>β<'));
});
