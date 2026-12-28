import { check, limits } from './archive.js';
import { inventory } from './inventory.js';
import { stylePatch, verifyStyle } from './style.js';
import { replacementContent } from './math.js';
import { preview } from './review.js';
import { resolve, verifySymbol } from './search.js';
import { escapeText, parseXml } from './xml.js';

const plans = new WeakMap();
const candidates = new WeakMap();
const lifetime = 30_000;
const stale = 'Целевой фрагмент изменился. Повторите поиск и проверьте замену.';
const maxEditBytes = 4 * 1024 * 1024;
const maxPreviewUnits = 16 * 1024 * 1024;

// Bound both the DOM (including non-element children and attributes) and
// the serialized index. XML length alone is a poor predictor of heap size.
function fits({ model, index }) {
  let nodes = 0, xml = 0, markup = 0;
  for (const { doc } of model.sources.values()) {
    nodes += doc.nodes;
    xml += doc.text.length;
  }
  for (const item of index.objects) markup += (item.omml?.length ?? 0) + item.text.length;
  return nodes <= 65_536 && xml <= 1024 * 1024 && markup <= 4 * 1024 * 1024;
}

// A timer must not keep an abandoned document alive. Check the deadline
// again on access because a background tab can delay the timer.
function expire(ref, token) {
  const owner = ref.deref();
  if (owner && candidates.get(owner)?.token === token) candidates.delete(owner);
}

function retain(owner, token, candidate) {
  if (!fits(candidate) || typeof WeakRef === 'undefined') return;
  const entry = { token, candidate, until: performance.now() + lifetime };
  entry.timer = setTimeout(expire, lifetime, new WeakRef(owner), token);
  entry.timer.unref?.();
  candidates.set(owner, entry);
}

export function takeCandidate(owner, plan) {
  const entry = candidates.get(owner);
  if (!entry) return null;
  clearTimeout(entry.timer);
  candidates.delete(owner);
  return entry.token === plans.get(plan)?.token && performance.now() < entry.until ? entry.candidate : null;
}

export function discardPlan(plan) {
  const saved = plans.get(plan);
  if (saved && candidates.get(saved.owner)?.token === saved.token) takeCandidate(saved.owner);
  plans.delete(plan);
}

function collect(index, edits, core, owner, revision) {
  check(!index.readOnly, index.readOnly);
  check(Array.isArray(edits) && edits.length && edits.length <= limits.edits,
    'Выберите от 1 до 5000 совпадений.');
  const patches = [];
  const replacements = new Map();
  let volume = 0;
  const styling = edits.some(edit => edit.scope === 'style');
  const styled = new Set();
  for (const { target, text, scope = 'symbol', omml, color } of edits) {
    check(!styling || scope === 'style', 'Примените оформление отдельной группой.');
    check(scope === 'style' || color === undefined, 'Цвет доступен только в режиме оформления.');
    const positions = resolve(target, owner, revision);
    const { objectId, part } = target;
    const record = index.records.get(objectId);
    check(record?.math && record.item.omml === target.omml, stale);
    const ns = record.node.namespaceURI;
    let range;
    let to;
    let appearance;
    if (scope === 'style') {
      check(text === undefined && omml === undefined && target.kind === 'formula' &&
        positions.whole && !styled.has(objectId) && !target.style?.reason &&
        typeof color === 'string' && target.style?.after === color.toUpperCase(),
      'Выберите каждую формулу целиком и только один раз.');
      styled.add(objectId);
      const result = stylePatch(record, color);
      check(!result.reason, result.reason);
      range = result;
      to = result.to;
      appearance = { before: result.before, after: result.after };
    } else if (scope === 'symbol') {
      check(omml === undefined && target.canReplace, 'Для замены символа выберите точное совпадение.');
      verifySymbol(text);
      check(target.matched !== text, 'Новое обозначение совпадает со старым.');
      range = positions.symbol;
      to = escapeText(text);
    } else {
      check(text === undefined && (scope === 'formula' || scope === 'fragment'), 'Структурная замена здесь недоступна.');
      const restriction = scope === 'formula' ? target.formulaRestriction : target.fragmentRestriction;
      check(!restriction, restriction);
      range = positions[scope];
      check(typeof omml === 'string' && omml.length <= limits.formula, 'Проверьте размер формулы замены.');
      const key = ns + omml;
      if (!replacements.has(key)) replacements.set(key, replacementContent(omml, core, ns));
      to = replacements.get(key);
    }
    const { start, end } = range;
    const from = record.doc.text.slice(start, end);
    check(from && from !== to, 'Заменяемый фрагмент не изменился.');
    volume += from.length + to.length;
    check(volume <= maxEditBytes, 'Группа правок слишком велика. Разделите её на несколько шагов.');
    patches.push({ objectId, part, start, end, from, to, scope, targetId: target.id, appearance });
  }
  return { patches, volume };
}

function group(patches, key) {
  const groups = new Map();
  for (const patch of patches) {
    if (!groups.has(patch[key])) groups.set(patch[key], []);
    groups.get(patch[key]).push(patch);
  }
  return groups;
}

// All positions refer to the same snapshot. Construct and check the new model
// without mutating the old one. Undo stores only the inverse slices.
export function transact(model, index, patches) {
  const sources = new Map(model.sources);
  const inverse = [];
  for (const [part, changes] of group(patches, 'part')) {
    const source = model.sources.get(part);
    const { text } = source.doc;
    let cursor = 0;
    let shift = 0;
    const chunks = [];
    for (const patch of changes.sort((a, b) => a.start - b.start)) {
      const { start, end, from, to, objectId } = patch;
      const record = index.records.get(objectId);
      check(record?.math && record.doc === source.doc && !record.item.readOnly, stale);
      const span = source.doc.span(record.node);
      check(start >= cursor, 'Правки пересекаются. Оставьте только одну замену для каждого участка.');
      check(start >= span.openEnd && end <= span.contentEnd && end > start && text.slice(start, end) === from, stale);
      chunks.push(text.slice(cursor, start), to);
      cursor = end;
      const next = start + shift;
      inverse.push({ ...patch, start: next, end: next + to.length, from: to, to: from });
      shift += to.length - from.length;
    }
    chunks.push(text.slice(cursor));
    const updated = chunks.join('');
    check(new TextEncoder().encode(updated).length <= limits.xml, 'После правки XML-часть превышает 12 МиБ.');
    sources.set(part, { ...source, doc: parseXml(updated) });
  }
  const next = { ...model, sources };
  const reviewed = inventory(next);
  check(!reviewed.readOnly && reviewed.objects.length === index.objects.length, 'Изменился состав объектов документа.');
  const changed = new Set(patches.map(patch => patch.objectId));
  for (const item of reviewed.objects) {
    const old = index.records.get(item.id)?.item;
    check(old && old.kind === item.kind && old.part === item.part && old.paragraph === item.paragraph &&
      old.number === item.number && old.sectionId === item.sectionId &&
      (changed.has(item.id) ? !item.readOnly : old.omml === item.omml && old.text === item.text),
    'Проверка правок не пройдена. Исходная версия сохранена.');
  }
  return { model: next, index: reviewed, inverse };
}

export function prepare(model, index, edits, core, owner, revision) {
  takeCandidate(owner);
  const { patches, volume } = collect(index, edits, core, owner, revision);
  const candidate = transact(model, index, patches);
  const changes = [];
  const warnings = new Set(model.warnings);
  const budget = { units: 0 };
  for (const [id, updates] of group(patches, 'objectId')) {
    const { item, math } = index.records.get(id);
    const next = candidate.index.records.get(id);
    let before = preview(item, core, budget);
    let after = preview(next.item, core, budget);
    const appearance = updates[0].appearance;
    if (appearance) {
      verifyStyle(index.records.get(id), next, appearance.after);
      before = Object.freeze({ ...before, color: appearance.before });
      after = Object.freeze({ ...after, color: appearance.after });
    }
    check(budget.units <= maxPreviewUnits, 'Предпросмотр слишком велик. Разделите замену на несколько групп.');
    for (const message of [...before.warnings, ...after.warnings]) warnings.add(message);
    if (math.formatWarning && updates.some(patch => patch.scope === 'formula' || patch.scope === 'fragment'))
      warnings.add('При структурной замене оформление выбранного участка задаёт редактор.');
    changes.push(Object.freeze({
      objectId: id, item, context: item.context, before, after,
      targets: Object.freeze(updates.map(patch => patch.targetId)),
    }));
  }
  const plan = Object.freeze({
    revision, total: patches.length, changes: Object.freeze(changes), warnings: Object.freeze([...warnings]),
  });
  const token = {};
  plans.set(plan, { patches, owner, revision, volume, token });
  // A standalone OMML string has no mutable document session.
  if (typeof owner === 'object') retain(owner, token, candidate);
  return plan;
}

export function verifyPlan(plan, owner, revision) {
  const saved = plans.get(plan);
  check(saved && saved.owner === owner && saved.revision === revision, 'План устарел. Проверьте замену заново.');
  return saved;
}
