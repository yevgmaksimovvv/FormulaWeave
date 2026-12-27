import { builtIn, schedule } from './tasks.js';

export const maxFiles = 200;
export const maxBytes = 16 * 1024;

const sessionKeys = ['version', 'experience', 'prior', 'comparison', 'order', 'tasks'];
const taskKeys = [
  'variant', 'method', 'firstMs', 'firstMatchMs', 'firstCorrect', 'finalCorrect', 'actions',
  'elapsedMs', 'completed', 'effort', 'errors', 'helpRequests', 'helpReceived', 'difficulty',
  'stopReason', 'manualActions',
];
const manualKeys = [...taskKeys, 'firstCheckedBy', 'finalCheckedBy'];
const actionKeys = ['keys', 'pointers', 'focus'];
const orderKeys = [...sessionKeys, ...manualKeys, ...actionKeys];

function fields(value, names) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}
const count = n => Number.isSafeInteger(n) && n >= 0;
const answer = n => n === null || (count(n) && n <= 9999);
const verdict = value => value === null || typeof value === 'boolean';

function validTask(row, step) {
  const local = builtIn(step.method);
  if (!fields(row, local ? taskKeys : manualKeys)
    || row.method !== step.method || row.variant !== step.variant
    || typeof row.completed !== 'boolean' || !count(row.elapsedMs)) return false;
  const first = row.firstMs !== null;
  if (first && (!count(row.firstMs) || row.firstMs > row.elapsedMs)) return false;
  if (row.completed && (!first || row.stopReason !== null)) return false;
  if (![null, 'stuck', 'declined', 'technical', 'interrupted'].includes(row.stopReason)
    || ![null, 'none', 'start', 'entry', 'edit', 'check', 'other'].includes(row.difficulty)
    || ![null, 1, 2, 3, 4, 5, 6, 7].includes(row.effort)
    || !answer(row.errors) || !answer(row.helpRequests) || !verdict(row.helpReceived)) return false;

  for (const [stage, submitted] of [['first', first], ['final', row.completed]]) {
    const score = row[stage + 'Correct'];
    if (!verdict(score) || (!submitted && score !== null)) return false;
    if (local) {
      if (submitted && score === null) return false;
    } else {
      const by = row[stage + 'CheckedBy'];
      if (score === null ? by !== null : !['observer', 'self'].includes(by)) return false;
    }
  }
  if (!local) return row.actions === null && row.firstMatchMs === null && answer(row.manualActions);
  if (!fields(row.actions, actionKeys) || !actionKeys.every(key => count(row.actions[key]))
    || row.manualActions !== null) return false;
  if (row.firstMatchMs === null) return row.firstCorrect !== true;
  // A correct draft can be edited again or abandoned before the first mark.
  return count(row.firstMatchMs) && row.firstMatchMs <= (row.firstMs ?? row.elapsedMs);
}

function parse(text) {
  const record = JSON.parse(text);
  if (!fields(record, sessionKeys) || record.version !== 1
    || ![null, 'first', 'occasionally', 'weekly'].includes(record.experience)
    || ![null, 'none', 'tried', 'regular'].includes(record.prior)
    || !['mathlive', 'word', 'docs', 'other'].includes(record.comparison)
    || ![1, 2, 3, 4].includes(record.order)
    || !Array.isArray(record.tasks) || ![1, 2].includes(record.tasks.length)) return null;
  const steps = schedule(record.order, record.comparison);
  if (!record.tasks.every((row, i) => validTask(row, steps[i]))) return null;
  // JSON.parse retains the last occurrence of a key. Reject ambiguous records.
  const keyCount = sessionKeys.length + record.tasks.reduce((n, row) =>
    n + (builtIn(row.method) ? taskKeys.length + actionKeys.length : manualKeys.length), 0);
  return text.match(/"(?:[^"\\]|\\.)*"\s*:/g)?.length === keyCount ? record : null;
}

export async function readRecords(files, cancelled = () => false) {
  if (files.length > maxFiles) throw new RangeError();
  const records = [];
  const seen = new Set();
  const input = { selected: files.length, duplicates: 0, oversized: 0, invalid: 0, unreadable: 0 };
  const decode = new TextDecoder('utf-8', { fatal: true });
  for (const file of files) {
    if (cancelled()) return null;
    if (file.size > maxBytes) {
      input.oversized++;
      continue;
    }
    let bytes;
    try {
      bytes = await file.arrayBuffer();
    } catch {
      input.unreadable++;
      continue;
    }
    let record;
    try {
      if (bytes.byteLength === file.size) record = parse(decode.decode(bytes));
    } catch { /* Never echo parser diagnostics or file metadata. */ }
    if (!record) {
      input.invalid++;
      continue;
    }
    // Normalize property order, whitespace and equivalent number spellings.
    const key = JSON.stringify(record, orderKeys);
    if (seen.has(key)) input.duplicates++;
    else {
      seen.add(key);
      records.push(record);
    }
  }
  return { records, input };
}
