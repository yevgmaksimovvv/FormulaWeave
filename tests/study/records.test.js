import assert from 'node:assert/strict';
import test from 'node:test';
import { readRecords, maxFiles, maxBytes } from '../../study/records.js';
import { summarize } from '../../study/aggregate.js';
import { builtIn, schedule } from '../../study/tasks.js';

const file = obj => new Blob([JSON.stringify(obj)]);
function record(comparison = 'mathlive', order = 1, check = 'observer') {
  return {
    version: 1, comparison, order, experience: 'weekly', prior: 'none',
    tasks: schedule(order, comparison).map(step => ({
      ...step, firstMs: 200, firstCorrect: true, finalCorrect: true, elapsedMs: 1000, completed: true,
      helpReceived: false, helpRequests: null, stopReason: null, effort: null, errors: null,
      difficulty: null, manualActions: null,
      ...builtIn(step.method)
        ? { firstMatchMs: 100, actions: { keys: 0, pointers: 0, focus: 0 } }
        : { firstMatchMs: null, actions: null, firstCheckedBy: check, finalCheckedBy: check },
    })),
  };
}

test('reordered copies are duplicates, invalid or excessive input is skipped without reading metadata', async () => {
  const valid = record();
  const copy = Object.fromEntries(Object.entries(valid).reverse());
  copy.tasks[0] = Object.fromEntries(Object.entries(copy.tasks[0]).reverse());
  const oversized = { size: maxBytes + 1, arrayBuffer() { assert.fail(); } };
  const unreadable = { size: 12, arrayBuffer() { throw Error('private'); } };
  const batch = await readRecords([
    file(valid), new Blob([JSON.stringify(copy, null, 2)]), file(record('word')), oversized, unreadable,
    new Blob(['{']), new Blob([new Uint8Array([0xff])]), file([]), file({ ...valid, extra: true }),
    new Blob([JSON.stringify(valid).replace('"version":1', '"version":3,"version":1')]),
  ]);
  assert.deepEqual(batch.input, { selected: 10, duplicates: 1, oversized: 1, unreadable: 1, invalid: 5 });
  assert.equal(batch.records.length, 2);
  assert.equal(await readRecords([file(valid)], () => true), null);
  await assert.rejects(readRecords(Array(maxFiles + 1).fill(file(valid))), RangeError);
});

test('reject incompatible schema, task order, scores and timings', async () => {
  const edit = changes => {
    const row = record('word');
    changes(row, ...row.tasks);
    return file(row);
  };
  const invalid = [
    edit(s => { s.version = 2; }), edit(s => { s.comparison = 'formulaweave'; }),
    edit(s => { s.prior = 'private'; }), edit(s => { s.order = 4; }), edit(s => { s.tasks.reverse(); }),
    edit(s => { s.tasks = []; }), edit((s, a) => { a.actions.extra = true; }),
    edit((s, a) => { a.actions.keys = -1; }), edit((s, a) => { a.manualActions = 0; }),
    edit((s, a) => { a.firstMatchMs = 201; }), edit((s, a) => { a.firstMs = null; }),
    edit((s, a) => { a.elapsedMs = 199; }), edit((s, a) => { a.firstMatchMs = null; }),
    edit((s, a) => { a.finalCorrect = null; }), edit((s, a) => { a.helpReceived = 'no'; }),
    edit((s, a) => { a.effort = 0; }), edit((s, a) => { a.helpRequests = 10000; }),
    edit((s, a) => { a.errors = 0.1; }), edit((s, a) => { a.stopReason = 'declined'; }),
    edit((s, a, b) => { b.firstCheckedBy = null; }), edit((s, a, b) => { b.firstMatchMs = 0; }),
    edit((s, a, b) => { b.actions = a.actions; }), edit((s, a, b) => { b.completed = false; }),
    edit((s, a, b) => { delete b.errors; }), edit((s, a, b) => { b.finalCheckedBy = 'auto'; }),
  ];
  assert.equal((await readRecords(invalid)).input.invalid, invalid.length);
});

test('use paired differences, not differences of independent medians, for either task order', async () => {
  const inputs = [[800, 2000], [3000, 1000], [4100, 1600], [1200, 1199]].map(([fw, other], i) => {
    const session = record('mathlive', i + 1);
    for (const task of session.tasks) task.elapsedMs = task.method === 'formulaweave' ? fw : other;
    return file(session);
  });
  const batch = await readRecords(inputs);
  const [all] = summarize(batch).groups;
  assert.deepEqual(all.orders, [1, 1, 1, 1]);
  assert.deepEqual(all.medians, [{ check: 'auto', pairs: 4, firstDeltaMs: 0, elapsedDeltaMs: 1000.5 }]);
  assert.equal(summarize(batch, 1).groups[0].medians[0].elapsedDeltaMs, -1200);
  assert.equal(summarize(batch, 2).sessions, 1);
  assert.equal(summarize(batch, 2).accepted, 4);
});

test('preserve unknown help and partial checks, separate methods, experience and verification source', async () => {
  const word = () => record('word');
  const self = record('word', 2, 'self');
  self.tasks[0].elapsedMs = 1500;
  const mixed = word();
  mixed.tasks[1].finalCheckedBy = 'self';
  const helped = word();
  helped.tasks[1].helpReceived = true;
  const unknown = word();
  unknown.tasks[1].helpReceived = null;
  const unverified = word();
  unverified.tasks[1].firstCheckedBy = unverified.tasks[1].firstCorrect = null;
  const declined = word();
  Object.assign(declined.tasks[1], { completed: false, finalCheckedBy: null, finalCorrect: null, stopReason: 'declined' });
  const wrong = word();
  wrong.tasks[0].firstCorrect = false;
  const single = word();
  single.tasks.pop();
  const records = [
    word(), self, mixed, helped, unknown, unverified, declined, wrong, single,
    { ...word(), experience: null }, { ...word(), prior: 'regular' }, record('docs'), record('other'),
  ];
  const batch = await readRecords(records.map(file));
  const result = summarize(batch);
  assert.equal(result.groups.length, 5);
  const [group] = result.groups;
  assert.equal(group.sessions, 9);
  assert.deepEqual(group.excluded, {
    single: 1, incomplete: 1, unverified: 1, incorrect: 1, helped: 1, unknownHelp: 1,
    mixedChecks: 1, unspecifiedMethod: 0, longDuration: 0,
  });
  assert.equal(result.groups.at(-1).excluded.unspecifiedMethod, 1);
  assert.deepEqual(group.medians, [
    { check: 'observer', pairs: 1, firstDeltaMs: 0, elapsedDeltaMs: 0 },
    { check: 'self', pairs: 1, firstDeltaMs: 0, elapsedDeltaMs: -500 },
  ]);
  const editor = group.attempts.find(row => row.method === 'word');
  assert.deepEqual([editor.started, editor.completed, editor.declined, editor.stopped], [8, 7, 1, 1]);
  assert.deepEqual([editor.helped, editor.unassisted, editor.unknownHelp, editor.unverified], [1, 6, 1, 1]);
  assert.deepEqual(editor.checks.find(score => score.check === 'observer'), { check: 'observer', started: 4, correct: 4 });
  assert.deepEqual(summarize(batch, 4).groups, []);
  assert.doesNotMatch(JSON.stringify(result), /tasks|variant|actions|difficulty/);
});

test('flag attempts at 24 hours, retain all outcomes and show both timing choices', async () => {
  const day = 86_400_000;
  const timed = (duration, order) => {
    const session = record('mathlive', order);
    session.tasks.find(row => row.method === 'formulaweave').elapsedMs = duration;
    return session;
  };
  const unknown = timed(day + 1, 4);
  unknown.tasks[0].helpReceived = null;
  const batch = await readRecords([
    file(timed(day - 1, 1)), file(timed(day, 2)), file(timed(Number.MAX_SAFE_INTEGER, 3)), file(unknown),
  ]);
  assert.equal(batch.records.length, 4);
  const a = summarize(batch);
  const b = summarize(batch, null, true);
  assert.deepEqual(a.timing, {
    reviewAfterMs: day, includeLong: false, flaggedSessions: 3, includedLongPairs: 0, excludedLongPairs: 2,
  });
  assert.deepEqual(b.timing, {
    reviewAfterMs: day, includeLong: true, flaggedSessions: 3, includedLongPairs: 2, excludedLongPairs: 0,
  });
  const before = a.groups[0], after = b.groups[0];
  assert.deepEqual(before.attempts, after.attempts);
  assert.deepEqual(before.attempts.map(row => row.started), [4, 4]);
  assert.deepEqual(before.attempts.map(row => row.checks[0].correct), [4, 4]);
  assert.deepEqual([before.excluded.unknownHelp, after.excluded.unknownHelp], [1, 1]);
  assert.deepEqual([before.excluded.longDuration, after.excluded.longDuration], [2, 0]);
  assert.equal(before.medians[0].elapsedDeltaMs, day - 1 - 1000);
  assert.equal(after.medians[0].elapsedDeltaMs, day - 1000);
  assert.deepEqual(before.durationReview, after.durationReview);
  assert.deepEqual(before.durationReview[0].withoutLong, { pairs: 1, firstDeltaMs: 0, elapsedDeltaMs: day - 1 - 1000 });
  assert.deepEqual(before.durationReview[0].withLong, { pairs: 3, firstDeltaMs: 0, elapsedDeltaMs: day - 1000 });
  assert.equal(summarize(batch, 1).timing.flaggedSessions, 0);
  const extreme = summarize(batch, 3).groups[0];
  assert.equal(extreme.medians.length, 0);
  assert.equal(extreme.durationReview[0].withoutLong, null);
  assert.equal(extreme.durationReview[0].withLong.elapsedDeltaMs, Number.MAX_SAFE_INTEGER - 1000);
});
