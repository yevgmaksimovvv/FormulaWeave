import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cases, documentBytes, targetHash } from './baseline-docx.mjs';
import { trial, timerMs } from './baseline-web.mjs';
import { sha256 } from './docx.mjs';
import { stats } from './common.mjs';

// Compare the two supplied builds, including startup of the first Worker.
// Each trial launches its own offline Chromium with a single renderer.
const [before, rounds = '4', count = '5000'] = process.argv.slice(2);
assert.ok(before && Number.isSafeInteger(+rounds) && +rounds > 0);
const sample = cases.find(s => s.name === 'plain-' + count);
assert.ok(sample);
const input = Buffer.from(documentBytes(sample));
const expected = targetHash(sample);
const builds = [];
for (const [label, path] of [['before', before], ['after', 'dist']]) {
  const script = await readFile(resolve(path, 'app.js'));
  builds.push({ label, entry: pathToFileURL(resolve(path, 'index.html')), bytes: script.length,
    hash: sha256(script), results: [] });
}
assert.notEqual(builds[0].hash, builds[1].hash);
console.log(JSON.stringify({ sample, node: process.version, timerMs, input: sha256(input), expected }));
for (let round = 1; round <= +rounds; round++) {
  for (const build of round % 2 ? builds : [...builds].reverse()) {
    const row = await trial(sample, input, build.entry);
    console.log(JSON.stringify({ label: build.label, round, ...row }));
    assert.deepEqual(row.errors, []);
    assert.equal(row.documentSha256, expected);
    assert.equal(row.workers, build.label === 'after' ? 1 : 0);
    if (build.label === 'after') assert.equal(row.mode, 'worker');
    build.results.push(row.metrics);
  }
}
for (const { label, hash, bytes, results } of builds) {
  const summary = Object.fromEntries(Object.keys(results[0]).map(
    key => [key, stats(results.map(row => row[key]))]));
  console.log(JSON.stringify({ label, hash, bytes, summary }));
}
