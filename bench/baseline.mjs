import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { environment, options, report, rotate, version } from './common.mjs';
import { sha256 } from './docx.mjs';
import { checkConversions, checkTex } from './baseline-core.mjs';
import { cases, checkCorruption, documentBytes } from './baseline-docx.mjs';
import { protocol, stamp, summarize, validate } from './baseline-report.mjs';
import { context, timerMs, trial } from './baseline-web.mjs';

const { runs, out } = options(8);
const read = file => readFileSync(new URL('../' + file, import.meta.url));
function build() {
  const { utc, ...env } = environment();
  assert.ok(env.commit && env.dirty === false, 'Use a clean checkout');
  const hashes = {};
  for (const file of ['index.html','app.js','app.css']) hashes[file] = sha256(read('dist/' + file));
  hashes.lock = sha256(read('package-lock.json'));
  return { ...env, hashes, formulaweave:version('..'), playwright:version('../node_modules/playwright'),
    fflate:version('../node_modules/fflate'), xmldom:version('../node_modules/@xmldom/xmldom'),
    context, timerMs };
}

// Build locally before collecting any timings, including when dist/ already exists.
await import('../scripts/build.mjs');
const start = build();
const inputs = new Map(cases.map(sample => [sample, Buffer.from(documentBytes(sample))]));
const controls = {
  conversions:checkConversions(), tex:checkTex(), corrupt:checkCorruption(),
  inputs:Object.fromEntries([...inputs].map(([sample, bytes]) => [sample.name, sha256(bytes)])),
};
// Establish the expected browser version independently of individual attempts.
const browser = await chromium.launch({ headless:true });
const environmentInfo = { ...start, chromium:browser.version(), utc:new Date().toISOString() };
await browser.close();
const data = { protocol, id:randomUUID(), runs, environment:environmentInfo, controls, trials:[] };
const key = stamp(data);
for (let i = 0; i < runs; i++) {
  for (const sample of rotate(cases, i)) {
    const result = await trial(sample, inputs.get(sample));
    data.trials.push({ round:i + 1, stamp:key, ...result });
  }
}
data.summary = summarize(data.trials);
assert.deepEqual(build(), start, 'Build changed during measurement');
report(data, out);
validate(data);
