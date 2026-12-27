import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { environment, options, report, rotate, stats, version } from './common.mjs';
import { sha256 } from './docx.mjs';

const root = new URL('../', import.meta.url);
const base = 'b316cfecd958da924306303f420fb8e8800b0f15';
const modes = ['reparse', 'reuse', 'deferred', 'compact'];
const sizes = [50, 500, 2500, 5000];
const run = (binary, args) => execFileSync(binary, args, { cwd: root, encoding: 'utf8', windowsHide: true });

// Load the original implementation directly from local Git, without a
// checkout. All other modules, inputs and dependencies are held constant.
function select(mode) {
  assert.ok(modes.includes(mode));
  const original = mode === 'reparse' ? ['xml', 'service', 'document', 'edit'] :
    mode === 'compact' ? [] : ['service'];
  const sources = new Map(original.map(name => {
    const path = 'src/docx/' + name + '.js';
    return [new URL(path, root).href, run('git', ['show', base + ':' + path])];
  }));
  const edit = new URL('src/docx/edit.js', root).href;
  const deferred = new URL('bench/deferred-review.mjs', root).href;
  registerHooks({
    load(url, context, next) {
      if (sources.has(url)) return { format: 'module', source: sources.get(url), shortCircuit: true };
      return next(url, context);
    },
    resolve(specifier, context, next) {
      if (mode === 'deferred' && context.parentURL === edit && specifier === './review.js')
        return { url: deferred, shortCircuit: true };
      return next(specifier, context);
    },
  });
}

async function trial(mode, count) {
  select(mode);
  const { createDocxService, pageSize } = await import('../src/docx/processor-entry.js');
  const { documentBytes, verifyCopy, targetHash } = await import('./baseline-docx.mjs');
  const sample = { count };
  const bytes = documentBytes(sample);
  const { execute } = createDocxService();
  const { documentId, revision } = execute({ type: 'open', bytes });
  const send = (type, args) => structuredClone(execute({ type, documentId, revision, ...args }));
  const { searchId } = send('search', { query: { symbol: 'T', role: 'denominator' } });
  const { targetIds } = send('all', { searchId });
  assert.equal(targetIds.length, count);
  const edits = targetIds.map(targetId => ({ targetId, text: 'τ' }));
  const metrics = {};
  function measure(name, fn) {
    const start = performance.now();
    const result = fn();
    metrics[name] = performance.now() - start;
    return result;
  }
  function heap() {
    global.gc();
    return process.memoryUsage().heapUsed;
  }
  metrics.searchHeap = heap();
  const plan = measure('prepareMs', () => send('prepare', { edits }));
  assert.equal(plan.total, count);
  assert.deepEqual(plan.warnings, []);
  const { planId } = plan;
  const last = Math.floor((count - 1) / pageSize);
  const views = measure('pagesMs', () => [0, last].map(page => send('page', { searchId, planId, page }).changes));
  assert.equal(views[0].length, pageSize);
  assert.equal(views[1].at(-1).after.text, count + 'τ');
  metrics.previewHeap = heap();
  const result = measure('confirmMs', () => send('confirm', { planId }));
  assert.equal(result.results.applied, count);
  assert.equal(result.revision, 1);
  assert.throws(() => send('confirm', { planId, revision: 1 }), /План/);
  metrics.appliedHeap = heap();
  const exported = measure('exportMs', () => send('export', { revision: 1 }).bytes);
  metrics.peakBytes = process.resourceUsage().maxRSS * 1024;
  metrics.editMs = metrics.prepareMs + metrics.pagesMs + metrics.confirmMs;
  const output = verifyCopy(sample, exported);
  assert.equal(output, targetHash(sample));
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const input = JSON.stringify([bytes, exported].map(part => Buffer.from(part).toString('base64')));
  execFileSync(python, ['-I', '-B', 'tests/docx/verify-copy.py', 'series', String(count)],
    { cwd: root, input, windowsHide: true });
  // Compare the visible pages as well as every byte of the unpacked parts.
  const pages = sha256(JSON.stringify(views.map(changes => changes.map(({ objectId, before, after }) =>
    [objectId, ...[before, after].map(v => [v.text, v.omml, v.mathml, v.warnings])]))));
  return { mode, count, input: sha256(bytes), output, pages, metrics };
}

if (process.argv[2] === '--trial') {
  console.log(JSON.stringify(await trial(process.argv[3], Number(process.argv[4]))));
} else {
  const { runs, out } = options(3);
  const start = environment();
  assert.ok(start.commit && start.dirty === false, 'Use a clean checkout');
  const versions = { xmldom: version('../node_modules/@xmldom/xmldom'), fflate: version('../node_modules/fflate'),
    python: run(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-B', '--version']).trim() };
  const lock = sha256(readFileSync(new URL('package-lock.json', root)));
  const trials = [];
  const summary = {};
  for (let round = 0; round < runs; round++) {
    for (const count of rotate(sizes, round)) {
      for (const mode of rotate(modes, round + sizes.indexOf(count))) {
        const row = JSON.parse(run(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url),
          '--trial', mode, String(count)]));
        assert.equal(row.mode, mode);
        assert.equal(row.count, count);
        trials.push({ round: round + 1, ...row });
      }
    }
  }
  for (const count of sizes) {
    const rows = trials.filter(t => t.count === count);
    for (const key of ['input', 'output', 'pages']) assert.ok(rows.every(t => t[key] === rows[0][key]), key);
    summary[count] = {};
    for (const mode of modes) {
      const subset = rows.filter(t => t.mode === mode);
      assert.equal(subset.length, runs);
      summary[count][mode] = Object.fromEntries(Object.keys(rows[0].metrics).map(key =>
        [key, stats(subset.map(t => t.metrics[key]))]));
    }
  }
  const end = environment();
  assert.equal(end.commit, start.commit);
  assert.equal(end.dirty, false);
  report({ base, environment: start, versions, lock, runs, trials, summary }, out);
}
