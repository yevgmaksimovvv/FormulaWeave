import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';
import { packVerified, unpack } from '../../src/docx/archive.js';
import { openDocx } from '../../src/docx/index.js';
import { saveDocx } from '../../src/docx/save.js';
import { basic, main, sample } from './fixtures.js';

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
  const script = fileURLToPath(new URL('./verify-copy.py', import.meta.url));
  const input = JSON.stringify([original, copy].map(bytes => Buffer.from(bytes).toString('base64')));
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const result = spawnSync(python, ['-I', '-B', script], { input, encoding: 'utf8', windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
