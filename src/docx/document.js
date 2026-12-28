import * as formulaCore from '../core/index.js';
import { check, packVerified, unpack } from './archive.js';
import { prepare, takeCandidate, transact, verifyPlan } from './edit.js';
import { inventory } from './inventory.js';
import { readPackage } from './package.js';
import { search } from './search.js';
import { diagnose } from './number-diagnostics.js';

function exportParts(parts, updated, index) {
  check(!index.readOnly, index.readOnly);
  const combined = new Map(parts);
  for (const [name, text] of updated) combined.set(name, new TextEncoder().encode(text));
  const { bytes, checked } = packVerified(combined);
  const reopened = inventory(readPackage(checked));
  check(!reopened.readOnly && reopened.objects.length === index.objects.length &&
    reopened.objects.every((item, i) => item.omml === index.objects[i].omml && item.number === index.objects[i].number),
  'Не удалось повторно прочитать исправленную копию DOCX.');
  return bytes;
}

export function openDocx(input, core = formulaCore) {
  const parts = unpack(input);
  let model = readPackage(parts);
  let index = inventory(model);
  const original = new Map(Array.from(model.sources, ([name, { doc }]) => [name, doc.text]));
  const owner = {};
  const updated = new Map();
  const past = [];
  const future = [];
  let volume = 0;
  let revision = 0;

  function commit({ patches, volume }, plan) {
    const next = takeCandidate(owner, plan) ?? transact(model, index, patches);
    if (plan) {
      for (const { objectId, after } of plan.changes) {
        check(next.index.records.get(objectId)?.item.omml === after.omml,
          'Результат отличается от предпросмотра. Проверьте замену заново.');
      }
    }
    model = next.model;
    index = next.index;
    for (const [part, { doc }] of model.sources) {
      if (doc.text === original.get(part)) updated.delete(part);
      else updated.set(part, doc.text);
    }
    revision++;
    return { patches: next.inverse, volume };
  }

  return Object.freeze({
    get sections() { return index.sections; },
    diagnose() { return diagnose(index); },
    get objects() { return index.objects; },
    get revision() { return revision; },
    get dirty() { return updated.size > 0; },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    get readOnly() { return index.readOnly; },
    warnings: Object.freeze(model.warnings),
    search(query = {}) { return search(index, query, core, owner, revision); },
    plan(edits) { return prepare(model, index, edits, core, owner, revision); },
    apply(plan) {
      const inverse = commit(verifyPlan(plan, owner, revision), plan);
      future.length = 0;
      past.push(inverse);
      volume += inverse.volume;
      while (past.length > 100 || volume > 16 * 1024 * 1024) volume -= past.shift().volume;
    },
    undo() {
      check(past.length, 'Нет правок для отмены.');
      future.push(commit(past.at(-1)));
      volume -= past.pop().volume;
    },
    redo() {
      check(future.length, 'Нет отменённых правок.');
      past.push(commit(future.at(-1)));
      volume += future.pop().volume;
    },
    exportCopy() { return exportParts(parts, updated, index); },
  });
}
