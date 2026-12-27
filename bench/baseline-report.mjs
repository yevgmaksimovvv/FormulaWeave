import assert from 'node:assert/strict';
import { rotate, stats } from './common.mjs';
import { sha256 } from './docx.mjs';
import { cases, targetHash } from './baseline-docx.mjs';

export const protocol = 'formulaweave-0.1.0/1';
// Probes and input archive hashes fixed before the first timed series.
const controlsSha256 = 'a08a84065f61ea5b3f143be762b558a514de7b3cec33e838fb43259ca84a16d0';
export const metrics = [
  'launchMs','startupMs','inputMs','openMs','searchMs','previewMs','toPreviewMs',
  'applyMs','saveMs','processingMs','longestGapMs','peakRendererBytes',
];
export const stamp = data => sha256(JSON.stringify([data.protocol, data.id, data.environment, data.controls, data.runs]));

export function summarize(trials) {
  return Object.fromEntries(cases.map(({ name }) => {
    const rows = trials.filter(t => t.name === name);
    const ok = rows.filter(t => !t.errors.length);
    return [name, {
      attempts:rows.length, failed:rows.length - ok.length,
      ...Object.fromEntries(metrics.map(key => [key, stats(ok.map(t => t.metrics[key]))])),
    }];
  }));
}

export function validate(data) {
  assert.equal(data.protocol, protocol);
  assert.match(data.id, /^[0-9a-f-]{36}$/);
  assert.match(data.environment.commit, /^[0-9a-f]{40}$/);
  assert.equal(data.environment.dirty, false);
  for (const field of ['formulaweave','node','chromium','playwright','mathlive','fflate','xmldom','platform','arch']) {
    assert.ok(typeof data.environment[field] === 'string' && data.environment[field], field);
  }
  for (const file of ['index.html','app.js','app.css','lock']) assert.match(data.environment.hashes[file], /^[0-9a-f]{64}$/);
  assert.equal(sha256(JSON.stringify(data.controls)), controlsSha256, 'Changed controls or input corpus');
  assert.ok(Number.isSafeInteger(data.runs) && data.runs > 0);
  assert.equal(data.trials.length, data.runs * cases.length);
  const key = stamp(data);
  const targets = new Map(cases.map(sample => [sample.name, targetHash(sample)]));
  for (const [i,t] of data.trials.entries()) {
    const round = Math.floor(i / cases.length);
    assert.equal(t.round, round + 1);
    assert.equal(t.name, rotate(cases, round)[i % cases.length].name);
    assert.equal(t.stamp, key, 'Mixed series or versions');
    assert.equal(t.chromium, data.environment.chromium);
    assert.deepEqual(t.errors, []);
    assert.equal(t.documentSha256, targets.get(t.name));
    assert.ok(Number.isSafeInteger(t.ticks) && t.ticks > 0);
    for (const name of metrics) assert.ok(Number.isFinite(t.metrics[name]) && t.metrics[name] > 0, name);
  }
  assert.deepEqual(data.summary, summarize(data.trials));
}

export function compare(first, second) {
  validate(first);
  validate(second);
  assert.notEqual(first.id, second.id, 'Same run');
  assert.equal(first.runs, second.runs);
  const { utc:a, ...left } = first.environment;
  const { utc:b, ...right } = second.environment;
  assert.ok(Number.isFinite(Date.parse(a)) && Number.isFinite(Date.parse(b)));
  assert.deepEqual(left, right, 'Different versions or environments');
  assert.deepEqual(first.controls, second.controls, 'Different reference results');
  // Show two distributions side by side. Never pool results across runs.
  return Object.fromEntries(cases.map(({ name }) => [
    name, Object.fromEntries(metrics.map(key => [
      key, [first.summary[name][key], second.summary[name][key]],
    ])),
  ]));
}
