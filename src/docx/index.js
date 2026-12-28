import * as formulaCore from '../core/index.js';
import { check, limits } from './archive.js';
import { prepare, transact, verifyPlan } from './edit.js';
import { inventory } from './inventory.js';
import { search } from './search.js';
import { isMath, parseXml } from './xml.js';

export { demoDocx, formulaDocx } from './sample.js';
export { prepareFormulaExport } from './matrix-export.js';
export { openDocx } from './document.js';
export { createDocxService, pageSize } from './service.js';
export { limits } from './archive.js';
export { groupNotation } from './notation-groups.js';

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
