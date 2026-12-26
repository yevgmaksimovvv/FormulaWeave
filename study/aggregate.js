import { builtIn } from './tasks.js';

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : sorted[mid - 1] / 2 + sorted[mid] / 2;
}

const success = row => row.completed && row.firstCorrect === true && row.finalCorrect === true;
const unverified = row => (row.firstMs !== null && row.firstCorrect === null)
  || (row.completed && row.finalCorrect === null);

function source(row) {
  if (builtIn(row.method)) return 'auto';
  const first = row.firstMs === null ? 'none' : row.firstCheckedBy ?? 'unknown';
  const final = row.completed ? row.finalCheckedBy ?? 'unknown' : 'none';
  return first === final ? first : first + '/' + final;
}

function countAttempt(rows, task) {
  const check = source(task);
  let row = rows.find(r => r.method === task.method);
  if (!row) {
    row = {
      method: task.method, checks: [], started: 0, completed: 0, unverified: 0,
      stopped: 0, declined: 0, helped: 0, unassisted: 0, unknownHelp: 0,
    };
    rows.push(row);
  }
  row.started++;
  if (task.completed) row.completed++;
  else row.stopped++;
  if (task.stopReason === 'declined') row.declined++;
  let scores = row.checks.find(item => item.check === check);
  if (!scores) {
    scores = { check, started: 0, correct: 0 };
    row.checks.push(scores);
  }
  scores.started++;
  if (success(task)) scores.correct++;
  if (unverified(task)) row.unverified++;
  if (task.helpReceived === null) row.unknownHelp++;
  else if (task.helpReceived) row.helped++;
  else row.unassisted++;
}

function group(records) {
  const { comparison, experience, prior } = records[0];
  const orders = [0, 0, 0, 0];
  const attempts = [];
  const pairs = new Map();
  const excluded = {
    single: 0, incomplete: 0, unverified: 0, incorrect: 0, helped: 0, unknownHelp: 0,
    mixedChecks: 0, unspecifiedMethod: 0,
  };

  for (const { tasks, order } of records) {
    orders[order - 1]++;
    for (const task of tasks) countAttempt(attempts, task);
    // Each session can supply at most one pair. Count the first exclusion reason.
    if (tasks.length !== 2) excluded.single++;
    else if (tasks.some(row => !row.completed)) excluded.incomplete++;
    else if (tasks.some(unverified)) excluded.unverified++;
    else if (!tasks.every(success)) excluded.incorrect++;
    else if (tasks.some(row => row.helpReceived === true)) excluded.helped++;
    else if (tasks.some(row => row.helpReceived === null)) excluded.unknownHelp++;
    else if (comparison === 'other') excluded.unspecifiedMethod++;
    else {
      const fw = tasks.find(row => row.method === 'formulaweave');
      const other = tasks.find(row => row.method === comparison);
      const check = source(other);
      if (check.includes('/')) {
        excluded.mixedChecks++;
        continue;
      }
      if (!pairs.has(check)) pairs.set(check, []);
      pairs.get(check).push({
        first: fw.firstMs - other.firstMs,
        elapsed: fw.elapsedMs - other.elapsedMs,
      });
    }
  }
  return {
    comparison, experience, prior, sessions: records.length, orders, attempts, excluded,
    medians: Array.from(pairs, ([check, values]) => ({
      check, pairs: values.length,
      firstDeltaMs: median(values.map(item => item.first)),
      elapsedDeltaMs: median(values.map(item => item.elapsed)),
    })),
  };
}

export function summarize({ records, input }, order = null) {
  const selected = order === null ? records : records.filter(row => row.order === order);
  const groups = new Map();
  for (const record of selected) {
    const key = JSON.stringify([record.comparison, record.experience, record.prior]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  return {
    format: 'formulaweave-summary', version: 1, input, accepted: records.length, order,
    sessions: selected.length, groups: Array.from(groups.values(), group),
  };
}
