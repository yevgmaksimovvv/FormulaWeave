import * as formulaCore from '../core/index.js';
import { check, limits, pack, sameBytes, unpack } from './archive.js';
import { prepare, transact, verifyPlan } from './edit.js';
import { inventory } from './inventory.js';
import { readPackage } from './package.js';
import { search } from './search.js';
import { isMath, parseXml } from './xml.js';

export { demoDocx, formulaDocx } from './sample.js';
export { prepareFormulaExport } from './matrix-export.js';
export { limits } from './archive.js';

function standalone(omml) {
  check(typeof omml === 'string' && omml.length <= limits.formula, 'Проверьте размер формулы OfficeMath.');
  const doc = parseXml(omml);
  check(isMath(doc.root, 'oMath'), 'Нужна одна формула OfficeMath.');
  const sources = new Map([['', { story: 'standalone', doc }]]);
  const model = { sources, warnings: [], readOnly: '' };
  return { model, index: inventory(model) };
}

export function searchOmml(omml, query = {}, core = formulaCore) {
  return search(standalone(omml).index, query, core, omml, 0);
}

export function planOmml(omml, edits, core = formulaCore) {
  const { model, index } = standalone(omml);
  return prepare(model, index, edits, core, omml, 0);
}

export function applyOmml(omml, plan) {
  const { patches } = verifyPlan(plan, omml, 0);
  const { model, index } = standalone(omml);
  const updated = transact(model, index, patches);
  return updated.model.sources.get('').doc.text;
}

function exportParts(parts, updated, index) {
  check(!index.readOnly, index.readOnly);
  const combined = new Map(parts);
  for (const [name, text] of updated) combined.set(name, new TextEncoder().encode(text));
  const result = pack(combined);
  const checked = unpack(result);
  check(checked.size === combined.size, 'При упаковке изменился состав DOCX.');
  for (const [name, bytes] of combined)
    check(checked.has(name) && sameBytes(bytes, checked.get(name)), 'Не удалось сверить части после упаковки DOCX.');
  const reopened = inventory(readPackage(checked));
  check(!reopened.readOnly && reopened.objects.length === index.objects.length &&
    reopened.objects.every((item, i) => item.omml === index.objects[i].omml && item.number === index.objects[i].number),
  'Не удалось повторно прочитать исправленную копию DOCX.');
  return result;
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

  function commit({ patches, volume }) {
    const next = transact(model, index, patches);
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
      const inverse = commit(verifyPlan(plan, owner, revision));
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
