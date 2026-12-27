import assert from 'node:assert/strict';
import { cases, documentBytes, targetHash } from '../../bench/baseline-docx.mjs';
import { trial, timerMs } from '../../bench/baseline-web.mjs';

const engines = ['js', 'wasm'];
const entries = Object.fromEntries(engines.map(engine => [
  engine, new URL('../../bench/.local/index/' + engine + '/index.html', import.meta.url),
]));
const primary = 'plain-5000';
const plan = [
  ['plain-50', 2], ['plain-500', 2], ['plain-2500', 2], ['tables', 2], [primary, 12],
];
const fields = ['processingMs', 'startupMs', 'inputMs', 'peakRendererBytes', 'toPreviewMs', 'longestGapMs'];
const emit = row => console.log(JSON.stringify(row));
const valid = n => Number.isFinite(n) && n >= 0;
const positiveInt = n => Number.isSafeInteger(n) && n > 0;

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return null;
  return {
    median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    p95: sorted[Math.ceil(n * 0.95) - 1],
  };
}

function summarize(rows) {
  if (!rows.length) return null;
  return Object.fromEntries(Object.keys(rows[0]).map(key => [key, stats(rows.map(row => row[key]))]));
}

function measure(result, engine, expected) {
  const { metrics: m, indexReport: r } = result;
  assert.deepEqual(result.errors, [], 'browser');
  assert.equal(result.mode, 'worker', 'mode');
  assert.equal(result.workers, 1, 'workers');
  assert.equal(result.documentSha256, expected, 'document');
  assert.ok(fields.every(key => valid(m[key])) && m.processingMs > 0 &&
    m.toPreviewMs <= m.processingMs && positiveInt(m.peakRendererBytes), 'metrics');
  assert.equal(r?.engine, engine, 'engine');
  assert.ok(positiveInt(r.calls), 'calls');
  assert.ok(Number.isSafeInteger(r.bytes) && r.bytes >= 0, 'bytes');
  assert.ok(Number.isSafeInteger(r.heapBytes) && r.heapBytes >= 0, 'heap');
  assert.ok(valid(r.loadMs) && valid(r.scanMs), 'timing');
  if (engine === 'wasm') assert.ok(r.bytes > 0 && r.heapBytes > 0, 'wasm');
  else assert.equal(r.bytes + r.heapBytes, 0);
  return {
    ...Object.fromEntries(fields.map(key => [key, m[key]])),
    calls: r.calls, bytes: r.bytes, heapBytes: r.heapBytes,
    loadMs: r.loadMs, scanMs: r.scanMs, indexMs: r.loadMs + r.scanMs,
  };
}

let failures = 0, attempts = 0, chromium;
const summaries = {};
emit({ type: 'plan', node: process.version, timerMs, plan });

for (const [name, rounds] of plan) {
  const sample = cases.find(s => s.name === name);
  assert.ok(sample, name);
  const input = Buffer.from(documentBytes(sample));
  const expected = targetHash(sample);
  const rows = { js: [], wasm: [] };
  for (let round = 1; round <= rounds; round++) {
    const order = round % 2 ? engines : [...engines].reverse();
    for (const engine of order) {
      attempts++;
      const id = { type: 'trial', name, round, engine };
      let result;
      try {
        result = await trial(sample, input, entries[engine], true);
        const metrics = measure(result, engine, expected);
        assert.ok(result.chromium, 'chromium');
        chromium ??= result.chromium;
        assert.equal(result.chromium, chromium, 'chromium-version');
        rows[engine].push(metrics);
        emit({ ...id, ok: true, metrics });
      } catch (error) {
        failures++;
        emit({ ...id, ok: false, errors: result?.errors?.length
          ? result.errors : [String(error.message ?? error).split('\n')[0].slice(0, 120)] });
      }
    }
  }
  summaries[name] = {};
  for (const engine of engines) {
    const completed = rows[engine].length;
    const metrics = summarize(rows[engine]);
    summaries[name][engine] = metrics;
    emit({ type: 'summary', name, engine, completed, failures: rounds - completed, metrics });
  }
}

const complete = attempts === 40 && failures === 0;
let decision = 'invalid', reductionPct = null;
if (complete) {
  const { js, wasm } = summaries[primary];
  reductionPct = 100 * (js.processingMs.median - wasm.processingMs.median) / js.processingMs.median;
  decision = wasm.processingMs.median <= 0.8 * js.processingMs.median &&
    wasm.processingMs.p95 <= js.processingMs.p95 &&
    wasm.inputMs.median <= js.inputMs.median ? 'consider-rust' : 'keep-js';
}
emit({ type: 'decision', primary, chromium, attempts, failures, complete, reductionPct, decision });
// Timings inform the decision. Missing or incorrect results fail the experiment.
if (!complete) process.exitCode = 1;
