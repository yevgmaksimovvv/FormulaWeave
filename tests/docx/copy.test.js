import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { packVerified, unpack } from '../../src/docx/archive.js';
import { createDocxService, openDocx } from '../../src/docx/index.js';
import { saveDocx } from '../../src/docx/save.js';
import { basic, formula, fraction, main, p, run, sample } from './fixtures.js';

function documentBytes() {
  return sample(basic, { extra: {
    'media/test.bin': Uint8Array.of(0, 7, 255),
    'custom/item.xml': strToU8('\ufeff<test>\r\n<!--x+1--></test>'),
  } });
}

test('изменение состава, имени или байтов части блокирует запись в выбранный файл', async t => {
  const source = documentBytes();
  const original = source.slice();
  const parts = unpack(source);
  let writes = 0;
  const handle = {
    async getFile() { return { size: 0, name: 'copy.docx' }; },
    async createWritable() { writes++; throw new Error('Открыта запись'); },
  };
  globalThis.window = { chrome: { webview: {} }, showSaveFilePicker: async () => handle };
  t.after(() => { delete globalThis.window; });
  for (const [change, reason] of [
    [copy => copy.delete('custom/item.xml'), /изменился состав/],
    [copy => copy.set('extra.bin', Uint8Array.of(1)), /изменился состав/],
    [copy => { copy.set('media/new.bin', copy.get('media/test.bin')); copy.delete('media/test.bin'); }, /сверить части/],
    [copy => copy.set('media/test.bin', Uint8Array.of(0, 8, 255)), /сверить части/],
    [copy => { copy.get('media/test.bin')[0] ^= 1; }, /сверить части/],
    [copy => copy.set(main, strToU8('<doc/>')), /сверить части/],
  ]) {
    const faultyWriter = expected => {
      const copy = new Map(expected);
      change(copy);
      return zipSync(Object.fromEntries(copy));
    };
    await assert.rejects(saveDocx('copy.docx', () => packVerified(parts, faultyWriter).bytes), reason);
  }
  assert.equal(writes, 0);
  assert.deepEqual(source, original);
  assert.deepEqual(unpack(source), parts);
});

test('исправленный DOCX повторно открывают FormulaWeave и независимый читатель ZIP и XML', () => {
  const source = documentBytes();
  const original = source.slice();
  const session = openDocx(source);
  const [target] = session.search({ symbol: 'x', role: 'numerator' });
  session.apply(session.plan([{ target, text: 'z' }]));
  const copy = session.exportCopy();
  assert.deepEqual(source, original);
  assert.equal(openDocx(copy).search({ symbol: 'z', role: 'numerator' }).length, 1);
  verifyCopy(original, copy, 'single');
});

function verifyCopy(original, copy, scenario) {
  const script = fileURLToPath(new URL('./verify-copy.py', import.meta.url));
  const input = JSON.stringify([original, copy].map(bytes => Buffer.from(bytes).toString('base64')));
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const result = spawnSync(python, ['-I', '-B', script, scenario], { input, encoding: 'utf8', windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
}

test('через службу меняются только знаменатели в таблице и сноске, поле и номера сохраняются', () => {
  const math = formula(fraction(run('T'), run('T')));
  const seq = '<w:fldSimple w:instr=" SEQ Formula "><w:r><w:t>42</w:t></w:r></w:fldSimple>';
  const table = '<w:tbl><w:tr><w:tc>' + p(math + seq) + '</w:tc></w:tr></w:tbl>';
  const locked = p('<w:fldSimple w:instr=" REF Source ">' + math + '</w:fldSimple>');
  const note = '<w:footnote w:id="7">' + p(math) + '</w:footnote>';
  const bytes = sample(table + locked, {
    related: [['footnotes', 'footnotes', note]],
    extra: { 'media/test.bin': Uint8Array.of(9, 0, 3) },
  });
  const original = bytes.slice();
  const { execute } = createDocxService();
  const { documentId, revision } = execute({ type: 'open', bytes });
  const send = (type, options = {}) => execute({ type, documentId, revision, ...options });
  const query = { symbol: 'T', role: 'denominator' };
  const { searchId } = send('search', { query });
  const hits = send('page', { searchId }).groups.flat();
  function position({ part, place, paragraph, table, row, column, note, number, ordinal, role, roles }) {
    return { part, place, paragraph, table, row, column, note, number, ordinal, role, roles };
  }
  const baseline = openDocx(original);
  assert.deepEqual(hits.map(position), baseline.search(query).map(position));
  assert.deepEqual(hits.map(hit => [hit.place, hit.canReplace, hit.number, hit.note]),
    [['table', true, '42', null], ['main', false, null, null], ['footnote', true, null, '7']]);
  const { targetIds } = send('all', { searchId });
  const plan = send('prepare', { edits: targetIds.map(targetId => ({ targetId, text: 'Z' })) });
  assert.equal(plan.total, 2);
  const applied = send('confirm', { planId: plan.planId });
  assert.equal(applied.results.applied, 2);
  const edited = send('export', { revision: applied.revision }).bytes;
  const undone = send('undo', { revision: applied.revision });
  assert.equal(undone.dirty, false);
  assert.deepEqual(unzipSync(send('export', { revision: undone.revision }).bytes), unzipSync(original));
  const redone = send('redo', { revision: undone.revision });
  assert.equal(redone.results.applied, 2);
  const copy = send('export', { revision: redone.revision }).bytes;
  assert.deepEqual(unzipSync(copy), unzipSync(edited));
  assert.deepEqual(bytes, original);
  const reopened = openDocx(copy);
  assert.deepEqual(reopened.search({ ...query, symbol: 'Z' }).map(position), hits.filter(h => h.canReplace).map(position));
  assert.deepEqual(reopened.search(query).map(position), [position(hits[1])]);
  assert.deepEqual(reopened.search({ role: 'numerator', symbol: 'T' }).map(position),
    baseline.search({ role: 'numerator', symbol: 'T' }).map(position));
  assert.deepEqual(reopened.search({ kind: 'field' }).map(h => h.field), ['SEQ', 'REF']);
  verifyCopy(original, copy, 'stories');
});
