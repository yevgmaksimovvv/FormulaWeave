import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildScripts } from '../../study/bundle.mjs';

test('study checks all imports before creating or replacing editor.js', async t => {
  const root = await mkdtemp(join(tmpdir(), 'formulaweave-study-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, 'dist');
  const result = join(out, 'editor.js');
  const write = (name, source) => writeFile(join(root, name), source);
  const build = () => buildScripts(root, out, '');
  await mkdir(join(root, 'study'));
  await mkdir(join(root, 'src/clipboard'), { recursive: true });
  await copyFile(new URL('../../study/no-transfer.js', import.meta.url), join(root, 'study/no-transfer.js'));
  await write('study/main.js', '');
  await write('study/summary.js', '');
  await write('study/editor.js', 'import "../src/clipboard/transfer.js"');
  await write('src/clipboard/transfer.js', 'window.unexpected = true');
  await assert.rejects(build(), /Unexpected study dependency: src\/clipboard\/transfer\.js/);
  await assert.rejects(readFile(result), { code: 'ENOENT' });

  await write('study/editor.js', 'import "../src/clipboard/arguments.js"');
  await write('src/clipboard/arguments.js', 'window.allowed = true');
  await build();
  const previous = await readFile(result, 'utf8');
  assert.match(previous, /allowed/);
  await write('src/clipboard/arguments.js', 'import "../../study/main.js"');
  await assert.rejects(build(), /Unexpected study dependency: src\/clipboard\/arguments\.js/);
  assert.equal(await readFile(result, 'utf8'), previous);
  await write('src/clipboard/arguments.js', 'window.changed = true');
  await write('study/summary.js', 'import "../src/clipboard/transfer.js"');
  await assert.rejects(build(), /Unexpected study dependency: src\/clipboard\/transfer\.js/);
  assert.equal(await readFile(result, 'utf8'), previous);
});
