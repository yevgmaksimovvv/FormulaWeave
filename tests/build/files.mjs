import assert from 'node:assert/strict';
import { cp, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { browser, word, cache, verify, checkImports } from '../../scripts/web-build.mjs';
import { demoDocx, openDocx } from '../../src/docx/index.js';

const receipt = await verify();
const { scripts } = receipt;
for (const [kind, { entry, inputs }] of Object.entries(scripts)) {
  for (const changed of [[entry], [...inputs, 'src/nonexistent.js'], [...inputs, entry]]) {
    const manifest = structuredClone(receipt);
    manifest.scripts[kind].inputs = changed;
    await assert.rejects(verify({ manifest }), { message: 'Input list mismatch: ' + kind });
  }
}
for (const name of ['src/word/index.js', 'src/word-tools/panel.js']) {
  assert.ok(scripts.word.inputs.includes(name));
  assert.ok(!scripts.browser.inputs.includes(name));
  assert.throws(() => checkImports('browser', [...scripts.browser.inputs, name]), /dependency/);
}
assert.throws(() => checkImports('browser', [...scripts.browser.inputs, 'study/main.js']), /dependency/);
const processor = await import(pathToFileURL(join(cache, 'docx-processor.mjs')));
const bytes = demoDocx();
assert.deepEqual(processor.openDocx(bytes).objects.map(item => item.omml),
  openDocx(bytes).objects.map(item => item.omml));

for (const kind of ['browser', 'word', 'processor']) {
  assert.ok(scripts[kind].inputs.includes('src/docx/service.js'), kind);
}
const { execute } = processor.createDocxService();
const { documentId, revision, sections } = execute({ type: 'open', bytes });
const query = { symbol: 'T', role: 'denominator', sectionId: sections[0].id };
const { searchId } = execute({ type: 'search', documentId, revision, query });
const { groups } = execute({ type: 'page', documentId, revision, searchId });
assert.deepEqual(groups.flat().map(hit => hit.number), ['1', '2', '3', '4']);
const edits = groups.flat().map(hit => ({ targetId: hit.id, text: 'τ' }));
const { planId } = execute({ type: 'prepare', documentId, revision, edits });
const committed = execute({ type: 'confirm', documentId, revision, planId });
const copy = execute({ type: 'export', documentId, revision: committed.revision });
assert.deepEqual(openDocx(copy.bytes).search({ ...query, symbol: 'τ' }).map(hit => hit.number), ['1', '2', '3', '4']);

const probe = await mkdtemp(join(cache, 'probe-'));
try {
  const site = join(probe, 'dist');
  await cp(browser, site, { recursive: true });
  await verify({ site });
  const extra = join(site, 'study.js');
  await writeFile(extra, 'void 0;');
  await assert.rejects(verify({ site }), /File list mismatch/);
  const manifest = await verify();
  manifest.files.browser['study.js'] = '0'.repeat(64);
  await assert.rejects(verify({ site, manifest }), /File list mismatch/);
  await unlink(extra);
  for (const name of ['app.js', 'app.css']) {
    await cp(join(word, name), join(site, name));
    await assert.rejects(verify({ site }), /mismatch/);
    await cp(join(browser, name), join(site, name));
  }
  await unlink(join(site, 'fonts/KaTeX_Main-Regular.woff2'));
  await assert.rejects(verify({ site }), /File list mismatch/);
  await assert.rejects(verify({ processor: join(cache, 'word-exchange.js') }), /Script mismatch/);
} finally { await rm(probe, { recursive: true }); }
console.log('OK. Separate entries, local DOCX parity, mismatched and missing files.');
