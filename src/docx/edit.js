import { check, limits } from './archive.js';
import { inventory } from './inventory.js';
import { replacementContent } from './math.js';
import { resolve, verifySymbol } from './search.js';
import { escapeText, parseXml } from './xml.js';

const plans = new WeakMap();
const stale = 'Целевой фрагмент изменился. Повторите поиск и проверьте замену.';
const maxEditBytes = 4 * 1024 * 1024;

function collect(index, edits, core, owner, revision) {
  check(!index.readOnly, index.readOnly);
  check(Array.isArray(edits) && edits.length && edits.length <= limits.edits,
    'Выберите от 1 до 5000 совпадений.');
  const patches = [];
  const replacements = new Map();
  let volume = 0;
  for (const { target, text, scope = 'symbol', omml } of edits) {
    const positions = resolve(target, owner, revision);
    const { objectId, part } = target;
    const record = index.records.get(objectId);
    check(record?.math && record.item.omml === target.omml, stale);
    const ns = record.node.namespaceURI;
    let range;
    let to;
    if (scope === 'symbol') {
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
    patches.push({ objectId, part, start, end, from, to, scope, targetId: target.id });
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

function preview(item, core) {
  const { omml, text } = item;
  let mathml = null;
  const warnings = [];
  try {
    if (core?.parseFormula && core?.serializeFormula) {
      const input = core.parseFormula(omml, 'omml');
      const output = core.serializeFormula(input.tree, 'mathml');
      mathml = output.text;
      warnings.push(...input.warnings, ...output.warnings);
    } else warnings.push('Для предварительного просмотра MathML нужен редактор формул.');
  } catch {
    warnings.push('Предпросмотр недоступен. Проверьте исходную разметку формулы.');
  }
  return Object.freeze({ omml, mathml, text, warnings: Object.freeze(warnings) });
}

export function prepare(model, index, edits, core, owner, revision) {
  const { patches, volume } = collect(index, edits, core, owner, revision);
  const candidate = transact(model, index, patches);
  const changes = [];
  const warnings = new Set(model.warnings);
  for (const [id, updates] of group(patches, 'objectId')) {
    const { item, math } = index.records.get(id);
    const before = preview(item, core);
    const after = preview(candidate.index.records.get(id).item, core);
    for (const message of [...before.warnings, ...after.warnings]) warnings.add(message);
    if (math.formatWarning && updates.some(patch => patch.scope !== 'symbol'))
      warnings.add('При структурной замене оформление выбранного участка задаёт редактор.');
    changes.push(Object.freeze({
      objectId: id, item, context: item.context, before, after,
      targets: Object.freeze(updates.map(patch => patch.targetId)),
    }));
  }
  const plan = Object.freeze({
    revision, total: patches.length, changes: Object.freeze(changes), warnings: Object.freeze([...warnings]),
  });
  plans.set(plan, { patches, owner, revision, volume });
  return plan;
}

export function verifyPlan(plan, owner, revision) {
  const saved = plans.get(plan);
  check(saved && saved.owner === owner && saved.revision === revision, 'План устарел. Проверьте замену заново.');
  return saved;
}
