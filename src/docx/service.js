import { check, limits } from './archive.js';
import { openDocx } from './document.js';
import { discardPlan } from './edit.js';
import { groupNotation } from './notation-groups.js';
import { reviewPlan } from './review.js';

export const pageSize = 12;
const staleTarget = 'Совпадение устарело или относится к другому документу. Повторите поиск.';
const stalePlan = 'План устарел. Проверьте замену заново.';

// These identifiers cross a structured-clone boundary. The positions in the
// XML, the original hits and the verified plan never leave the service.
function uniqueId() {
  return crypto.getRandomValues(new Uint32Array(4)).join('-');
}

const selectable = hit => hit.style ? !hit.style.reason : hit.canReplace;

function results(hits, review = null) {
  const searchId = uniqueId();
  const targets = new Map(), groups = new Map();
  let available = 0;
  for (const hit of hits) {
    const id = searchId + '.' + targets.size;
    targets.set(id, hit);
    if (!groups.has(hit.objectId)) groups.set(hit.objectId, []);
    groups.get(hit.objectId).push(id);
    if (selectable(hit)) available++;
  }
  return {
    targets, groups: [...groups.values()], review,
    summary: { searchId, ...(review?.styled ? { styled: true } : {}), available, matchCount: hits.length, groupCount: groups.size, applied: review?.total ?? 0 },
  };
}

// Only the first occurrence needs the formula markup. A fragment's OMML is
// requested separately when the editor binds to that exact occurrence.
function occurrence(hit, id, first) {
  const { objectId, role, roles, shape, matched, readOnly, canReplace, canReplaceFragment } = hit;
  const entry = { id, objectId, role, roles, shape, matched, readOnly, canReplace, canReplaceFragment };
  if (hit.notation) {
    const { label, face, alphabet } = hit.notation;
    entry.notation = { label, face, alphabet };
  }
  const { part, story, place, paragraph, note, table, row, column, sectionId, section, context,
    kind, field, number, ordinal, omml, text, formulaRestriction } = hit;
  return { ...entry, ...(hit.style ? { style: hit.style } : {}), part, story, place, paragraph, note, table, row, column, sectionId, section, context,
    kind, field, number, ordinal, formulaRestriction, ...(first ? { omml, text } : {}) };
}

export function createDocxService(core) {
  let doc, documentId, found, binding, pending, redoPreview;
  let originalMath;

  function status() {
    // transact сохраняет порядок объектов. Учитываем повторную правку и отмену.
    const changedFormulas = doc.dirty ? doc.objects.reduce((n, item, i) =>
      n + Number(item.kind === 'formula' && item.omml !== originalMath[i]), 0) : 0;
    return { documentId, revision: doc.revision, changedFormulas, dirty: doc.dirty, canUndo: doc.canUndo, canRedo: doc.canRedo };
  }

  function cancel() {
    if (pending) discardPlan(pending.plan);
    pending = null;
  }

  function reset() {
    cancel();
    found = binding = null;
  }

  function open(bytes) {
    const next = openDocx(bytes, core);
    const counts = { formula: 0, field: 0, ole: 0, picture: 0 };
    for (const item of next.objects) counts[item.kind]++;
    documentId = uniqueId();
    doc = next;
    originalMath = next.objects.map(item => item.omml);
    reset();
    redoPreview = null;
    return { ...status(), counts, readOnly: doc.readOnly, warnings: doc.warnings, sections: doc.sections };
  }

  function target(id) {
    const hit = found?.targets.get(id);
    check(hit, staleTarget);
    return hit;
  }

  function bind({ targetId, scope }) {
    const hit = target(targetId);
    check(!hit.style && !hit.notation, 'Для правки целой формулы откройте её в обычном поиске.');
    check(scope === 'formula' || scope === 'fragment', staleTarget);
    const omml = scope === 'formula' ? hit.omml : hit.fragmentOmml;
    const restriction = scope === 'formula' ? hit.formulaRestriction : hit.fragmentRestriction;
    check(omml, staleTarget);
    // Keep at most one editor target across filter changes, until the next revision.
    binding = { id: uniqueId(), hit, scope };
    if (pending?.bindingId) cancel();
    return { bindingId: binding.id, omml, restriction };
  }

  function prepare({ edits }) {
    cancel();
    check(Array.isArray(edits) && edits.length && edits.length <= limits.edits, 'Выберите от 1 до 5000 совпадений.');
    // A bound target may be outside the current search. Its single comparison
    // must describe the entire transaction, including after a filter change.
    const changes = [];
    let editorBinding;
    const count = edits.length;
    for (let i = 0; i < count; i++) {
      const { targetId, bindingId, scope, text, omml, color } = edits[i];
      if (scope === 'style') {
        const hit = target(targetId);
        check(hit.style && bindingId === undefined && text === undefined && omml === undefined,
          'Оформление нельзя совмещать с заменой.');
        check(!hit.style.reason, hit.style.reason);
        check(typeof color === 'string' && color.toUpperCase() === hit.style.after.toUpperCase(),
          'Цвет изменился. Повторите поиск.');
        changes.push({ target: hit, scope, color });
        continue;
      }
      check(color === undefined, 'Оформление нельзя совмещать с заменой.');
      if (bindingId !== undefined) {
        check(count === 1, 'Через редактор можно внести только одну правку за раз.');
        check(binding && bindingId === binding.id && scope === binding.scope && targetId === undefined, staleTarget);
        check(text === undefined && typeof omml === 'string', 'Для замены в редакторе нужна формула OfficeMath.');
        editorBinding = bindingId;
        changes.push({ target: binding.hit, scope: binding.scope, omml });
      } else {
        check((scope === undefined || scope === 'symbol') && omml === undefined,
          'По совпадению можно заменить только символ. Для правки формулы откройте её в редакторе.');
        const hit = target(targetId);
        check(!hit.style, 'Оформление нельзя совмещать с заменой.');
        check(!hit.notation || found.groupSelected, 'Сначала выберите группу обозначений.');
        changes.push({ target: hit, text });
      }
    }
    const plan = doc.plan(changes);
    const planId = uniqueId();
    const preview = reviewPlan(plan);
    pending = { planId, plan, bindingId: editorBinding, preview };
    return { planId, total: plan.total, affectedFormulas: plan.changes.length, warnings: plan.warnings,
      change: plan.total === 1 ? preview.comparison(plan.changes[0].item) : null };
  }

  function checkedPlan(id) {
    check(pending && id === pending.planId, stalePlan);
    return pending;
  }

  function page({ page = 0, planId }) {
    check(Number.isSafeInteger(page) && page >= 0 && page * pageSize < Math.max(1, found.groups.length),
      'Страница не найдена.');
    const review = planId === undefined ? found.review : checkedPlan(planId).preview;
    const start = page * pageSize;
    const groups = found.groups.slice(start, start + pageSize).map(ids =>
      ids.map((id, i) => occurrence(target(id), id, i === 0)));
    const changes = review ? groups.map(([hit]) => review.comparison(hit)).filter(Boolean) : [];
    return { groups, changes };
  }

  function commit(type, planId) {
    let review = null;
    if (type === 'confirm') {
      const prepared = checkedPlan(planId);
      doc.apply(prepared.plan);
      review = prepared.preview;
    } else {
      doc[type]();
      if (type === 'redo') review = redoPreview;
    }
    redoPreview = type === 'undo' ? found?.review : null;
    reset();
    if (review) {
      const hits = doc.search({ kind: 'formula' }).filter(review.has);
      found = results(hits, review);
    }
    return { ...status(), results: found ? { ...found.summary } : null };
  }

  function dispatch(command) {
    const { type } = command;
    if (type === 'open') return open(command.bytes);
    check(doc && command.documentId === documentId && command.revision === doc.revision,
      'Документ изменился. Повторите поиск и проверьте замену.');
    const version = { documentId, revision: doc.revision };
    switch (type) {
      case 'diagnose':
        return { ...version, ...doc.diagnose() };
      case 'locate': {
        const { objectId, kind } = command.query ?? {};
        check(typeof objectId === 'string' && (kind === 'formula' || kind === 'field'), staleTarget);
        const [hit] = doc.search({ objectId, kind });
        check(hit && hit.objectId === objectId && hit.story === 'main', staleTarget);
        const item = occurrence(hit, '', true);
        // A report location is read-only and carries neither a field payload
        // nor the surrounding sentence. It cannot be used as an edit ticket.
        return { ...version, hit: { ...item, context:'', text:'', matched:'',
          omml: hit.kind === 'formula' && !hit.readOnly ? item.omml : null } };
      }
      case 'search': {
        cancel();
        const previous = found?.notationContext;
        found = null;
        if (command.query?.notation) {
          const { notation, notationGroup, ...filters } = command.query;
          const signature = JSON.stringify([notation,Object.keys(filters).sort().map(key=>[key,filters[key]])]);
          const context = notationGroup ? previous : { prefix:uniqueId() + ':', signature };
          check(context && context.signature === signature &&
            (!notationGroup || (typeof notationGroup === 'string' && notationGroup.startsWith(context.prefix))), staleTarget);
          const choice = notationGroup ? notationGroup.slice(context.prefix.length) : '';
          check(!notationGroup || !!choice, staleTarget);
          const { hits, groups } = groupNotation(doc.search(command.query), notation, choice);
          found = results(hits);
          found.notationContext = context;
          found.groupSelected = notation === 'symbols' && !!choice;
          if (!found.groupSelected) found.summary.available = 0;
          found.summary.notationGroups = groups.map(({value,label})=>({value:context.prefix + value,label}));
        } else found = results(doc.search(command.query));
        return { ...version, ...found.summary };
      }
      case 'page':
      case 'all':
        check(found && found.summary.searchId === command.searchId, staleTarget);
        if (type === 'page') return { ...version, searchId: command.searchId, ...page(command) };
        check(found.groupSelected !== false, 'Сначала выберите группу обозначений.');
        check(found.summary.available <= limits.edits, 'Выберите до 5000 совпадений.');
        return { ...version, targetIds: [...found.targets].filter(([, hit]) => selectable(hit)).map(([id]) => id) };
      case 'bind':
        return { ...version, ...bind(command) };
      case 'prepare':
        return { ...version, ...prepare(command) };
      case 'cancel':
        checkedPlan(command.planId);
        cancel();
        return version;
      case 'confirm':
      case 'undo':
      case 'redo':
        return commit(type, command.planId);
      case 'export':
        return { ...version, bytes: doc.exportCopy() };
      default:
        throw Error('Неизвестная команда DOCX.');
    }
  }

  // The synchronous path must not allow a nested command to change the
  // document between the version check and the end of a transaction.
  let busy = false;
  function execute(command) {
    check(!busy, 'Дождитесь завершения операции DOCX.');
    busy = true;
    try { return dispatch(command); }
    finally { busy = false; }
  }

  return Object.freeze({ execute });
}
