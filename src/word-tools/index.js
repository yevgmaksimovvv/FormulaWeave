import { groupNotation } from '../docx/notation-groups.js';
import { isRecord } from '../contracts/input.js';

// The main-story XML and COM objects stay in Word. The editor sees isolated
// OMML, position labels and opaque selection / confirmation tickets.
const stale = 'Документ или выбор изменился. Обновите список формул Word.';
const unconfirmed = 'Не удалось подтвердить результат. Проверьте документ и историю отмены Word. ' +
  'Нажмите Ctrl+Z в Word, только если верхняя команда в списке — эта правка FormulaWeave.';
const unsupported = 'В Word можно заменить одиночную букву или цифру в аргументе дроби, корня, индекса или предела. Для другой правки откройте копию DOCX.';
const filterKeys = ['kind', 'story', 'place', 'sectionId', 'number', 'paragraph', 'ordinal', 'table', 'row', 'column', 'objectId'];

// Текущий мост передаёт записи без версии и признака варианта. Проверяем
// вложенные записи до того, как локальная модель добавит kind: 'formula'.
const knownRecord = value => isRecord(value) && !('version' in value) && !('kind' in value) && !('action' in value);
function listOf(items, limit, valid = knownRecord) {
  if (!Array.isArray(items) || items.length > limit) return false;
  for (const item of items) if (!valid(item)) return false;
  return true;
}

export const validScheme = value => typeof value === 'string' &&
  /^(?:continuous\.dot|h[12]\.(?:dot|dash))\.(?:left|right)$/.test(value);

function validChapters(row) {
  return ['chapter1', 'chapter2'].every(k => !Object.hasOwn(row, k) ||
    (Number.isInteger(row[k]) && row[k] >= 0 && row[k] <= 500000));
}

export function knownToolsReply(action, data) {
  if (!knownRecord(data)) return false;
  if (data.ok !== true) return true;
  if (action === 'tools.scan') {
    const n = data.numbering;
    return listOf(data.items, 512, item => knownRecord(item) && validChapters(item) && listOf(item.slots, 128)) &&
      knownRecord(n) && listOf(n.targets, data.items.length) &&
      (!Object.hasOwn(n, 'scheme') || validScheme(n.scheme)) &&
      (!Object.hasOwn(n, 'conflicts') || listOf(n.conflicts, 10, validScheme)) &&
      (!Object.hasOwn(n, 'schemeError') || (typeof n.schemeError === 'string' &&
        n.schemeError.length <= 1024 && !/[\p{Cc}\p{Cs}]/u.test(n.schemeError)));
  }
  return action !== 'tools.prepare' || listOf(data.changes, 128);
}

function requireValue(value, reason = stale) {
  if (!value) throw new Error(reason);
}

function context(item) {
  const parts = [item.section, 'абзац ' + item.paragraph];
  if (item.table) parts.push('таблица ' + item.table, 'строка ' + item.row, 'столбец ' + item.column);
  if (item.number) parts.push('№ ' + item.number);
  return parts.join(' · ');
}

function fileLabel(name) {
  if (typeof name !== 'string' || name.length > 255 || !name.trim() || name === '.' || name === '..' ||
      /[/\\:*?"<>|\p{Cc}\p{Cf}\p{Cs}]|%(?:25)*(?:2f|5c|3a)/iu.test(name)) return 'Документ Word';
  return name;
}

function location(placement, scheme) {
  if (placement === 'inline') return 'В той же строке справа от формулы.';
  if (placement !== 'below') return '';
  return 'Под формулой ' + (scheme.endsWith('.left') ? 'слева' : 'справа') + ', в отдельном абзаце с привязкой к формуле.';
}

// Preview only. Word verifies the saved scheme and derives the numbers again.
export function numberingPlan(scan, scheme = scan.numbering.scheme) {
  requireValue(validScheme(scheme));
  const n = scan.numbering;
  const changed = scheme !== n.scheme;
  const item = scan.items.find(row => row.id === n.selected);
  const [source, separator] = scheme.split('.');
  const chapter = row => source === 'continuous' ? 1 : source === 'h1' ? row.chapter1 : row.chapter2;
  const missing = 'Не определена глава. Проверьте заголовок перед формулой или выберите другую схему.';
  const conflict = n.conflicts?.includes(scheme) ?
    'Имя последовательности занято другим полем. Выберите другую схему или верните прежнюю.' : '';
  const problem = conflict || (!changed && n.schemeError) || (n.targets.some(t => !chapter(t.item)) ? missing : '');
  const addError = n.addError || problem || (item && !chapter(item) ? missing : '');
  function value(row) {
    const prefix = source === 'continuous' ? '' : chapter(row) + (separator === 'dot' ? '.' : '-');
    return prefix + (1 + n.targets.filter(t =>
      t.item.ordinal < row.ordinal && chapter(t.item) === chapter(row)).length);
  }
  const proposed = item && !addError ? value(item) : null;
  const sample = problem ? [] : n.targets.slice(0, 3).map(t => value(t.item));
  if (!sample.length && proposed) sample.push(proposed);
  return { changed, problem, addError, item, proposed, sample, location: location(n.placement, scheme) };
}

function inventory(reply) {
  const sections = new Map();
  const items = reply.items.map(item => {
    if (!sections.has(item.sectionId)) sections.set(item.sectionId, Object.freeze({
      id: item.sectionId, title: item.section, paragraph: Number(item.sectionId.slice(1)),
    }));
    return Object.freeze({
      ...item, objectId: item.id, kind: 'formula', story: 'main', context: context(item),
      slots: Object.freeze(item.slots.map(slot => Object.freeze({ ...slot }))),
    });
  });
  const targets = reply.numbering.targets.map(target => {
    const item = items.find(row => row.id === target.target);
    requireValue(item?.omml);
    return Object.freeze({ ...target, item });
  });
  const scheme = reply.numbering.scheme ?? 'continuous.dot.right';
  const numbering = Object.freeze({
    schemeError: '', ...reply.numbering, scheme, targets: Object.freeze(targets),
    conflicts: Object.freeze([...(reply.numbering.conflicts ?? [])]),
    location: location(reply.numbering.placement, scheme),
  });
  return Object.freeze({
    name: fileLabel(reply.name), items: Object.freeze(items), sections: Object.freeze([...sections.values()]), numbering,
    fields: reply.fields, pictures: reply.pictures, embedded: reply.embedded,
  });
}

function selectedBy(item, query) {
  return filterKeys.every(key => query[key] == null || query[key] === '' ||
    String(item[key] ?? '') === String(query[key]));
}

// The standalone DOCX index identifies each hit by its UTF-16 offset in
// exactly the supplied OMML. Recheck the whole proposed delta with applyOmml
// before exposing a confirmation, even when several T occur in one formula.
function slotFor(item, hit) {
  if (item.readOnly || !hit.canReplace) return null;
  const offset = Number(hit.id.slice(hit.id.lastIndexOf('.') + 1));
  return item.slots.find(s => s.offset === offset && item.omml[offset] === hit.matched &&
    s.symbol === hit.matched && s.role === hit.role);
}

export function createWordTools(request, { searchOmml, planOmml, applyOmml }) {
  let scan = null;
  let token = null;
  let pending = null;
  let proposal = 0;
  let running = false;
  let generation = 0;
  let hits = new WeakMap();
  let notation = null;

  function forgetGroup() {
    proposal++;
    pending = null;
    hits = new WeakMap();
  }

  function chooseNotation(rows, choice = '') {
    requireValue(scan && notation && notation.rows === rows);
    forgetGroup();
    const result = groupNotation(rows, notation.mode, choice);
    if (notation.mode !== 'symbols' || !choice) return result;
    // Только текущая группа получает объекты, пригодные для подтверждения.
    const visible = result.hits.map(row => {
      const current = Object.freeze({ ...row });
      const entry = notation.slots.get(row);
      if (entry) hits.set(current, entry);
      return current;
    });
    return { groups: result.groups, hits: visible };
  }

  function reset() {
    generation++;
    scan = token = pending = null;
    notation = null;
    hits = new WeakMap();
  }

  async function send(action, payload) {
    requireValue(!running, 'Дождитесь ответа Word.');
    running = true;
    const before = generation;
    const failure = ['number', 'reference', 'apply', 'update'].includes(action) ? unconfirmed : stale;
    let answered = false;
    try {
      const result = await request('tools.' + action, payload);
      requireValue(knownToolsReply('tools.' + action, result), failure);
      answered = true;
      requireValue(generation === before, failure);
      requireValue(result?.ok === true, result?.error || failure);
      return result;
    } catch (error) {
      if (before === generation) reset();
      if (!answered && failure === unconfirmed) throw new Error(unconfirmed);
      throw error;
    } finally {
      running = false;
    }
  }

  async function refresh({ explicit = false } = {}) {
    requireValue(!running, 'Дождитесь ответа Word.');
    reset();
    const requested = generation;
    const reply = await send('scan', explicit === true ? { refresh: true } : {});
    requireValue(requested === generation && reply?.token && Array.isArray(reply.items));
    const next = inventory(reply);
    requireValue(requested === generation);
    scan = next;
    token = reply.token;
    return scan;
  }

  function search(query = {}) {
    requireValue(scan);
    if (notation || query.notation) forgetGroup();
    notation = null;
    const slots = query.notation ? new WeakMap() : hits;
    const results = [];
    let units = 0;
    const { shape, role, within, symbol, format, fragment, text, similar, includeSkipped } = query;
    const math = { shape, role, within, symbol, format, fragment, text, similar, includeSkipped };
    if (query.notation) math.notation = query.notation;
    for (const item of scan.items) {
      if (!item.omml || !selectedBy(item, query)) continue;
      for (const hit of searchOmml(item.omml, math)) {
        requireValue(results.length < 5000, 'Уточните запрос или выберите раздел. Найдено больше 5000 совпадений.');
        if (hit.notation) {
          units += hit.notation.key.length + hit.notation.face.length;
          requireValue(units <= 4 * 1024 * 1024, 'Слишком много данных для группировки. Выберите раздел или уточните запрос.');
        }
        const slot = query.notation === 'repeats' ? null : slotFor(item, hit);
        const row = Object.freeze({
          id: item.id + '.' + hit.id, objectId: item.id, item, matched: hit.matched,
          ...(hit.notation ? { notation: Object.freeze({ ...hit.notation }) } : {}),
          shape: hit.shape, role: hit.role, roles: hit.roles && Object.freeze([...hit.roles]), canReplace: !!slot,
          readOnly: item.readOnly || hit.readOnly || (slot ? '' : query.notation === 'repeats' ? 'Повторы доступны только для просмотра.' : symbol || query.notation ? unsupported : 'Для замены задайте точный символ.'),
        });
        if (slot && (symbol || query.notation === 'symbols')) slots.set(row, { slot, item, hit });
        results.push(row);
      }
    }
    if (query.notation) notation = { mode: query.notation, rows: results, slots };
    return Object.freeze(results);
  }

  async function prepare(selection, text) {
    requireValue(scan && !running);
    pending = null;
    const currentProposal = ++proposal;
    requireValue(Array.isArray(selection) && selection.length > 0 && selection.length <= 128,
      'Выберите от 1 до 128 совпадений.');
    requireValue(typeof text === 'string' && /^[A-Za-z0-9Α-ΡΣ-Ωα-ωА-Яа-яЁё]$/u.test(text),
      'Введите одну латинскую, греческую или русскую букву либо цифру.');
    const picks = [];
    const groups = new Map();
    for (const row of selection) {
      const chosen = hits.get(row);
      requireValue(chosen && row.matched === selection[0].matched && !picks.includes(chosen.slot.key));
      picks.push(chosen.slot.key);
      if (!groups.has(chosen.item)) groups.set(chosen.item, []);
      groups.get(chosen.item).push({ target: chosen.hit, text });
    }
    const warnings = new Set();
    const expected = new Map();
    for (const [item, edits] of groups) {
      const plan = planOmml(item.omml, edits);
      requireValue(plan.total === edits.length && plan.changes.length === 1);
      const { before, after } = plan.changes[0];
      requireValue(before.mathml && after.mathml, 'Не удалось построить предпросмотр. Откройте копию DOCX.');
      expected.set(item.id, { item, before, after, xml: applyOmml(item.omml, plan) });
      for (const message of plan.warnings) warnings.add(message);
    }

    const requested = generation;
    const reply = await send('prepare', { token, picks, text });
    requireValue(requested === generation && reply?.plan &&
      reply.count === picks.length && reply.changes?.length === expected.size);
    const changes = reply.changes.map(change => {
      const local = expected.get(change.target);
      requireValue(local && change.before === local.item.omml && change.after === local.xml);
      expected.delete(change.target);
      return Object.freeze({ item: local.item, before: local.before, after: local.after });
    });
    const preview = Object.freeze({
      total: picks.length, changes: Object.freeze(changes), warnings: Object.freeze([...warnings]),
    });
    requireValue(requested === generation);
    if (currentProposal === proposal) pending = { preview, key: reply.plan };
    return preview;
  }

  async function finish(action, fields, count) {
    requireValue(scan && !running);
    const payload = action === 'apply' ? fields : { token, ...fields };
    reset();
    const requested = generation;
    const reply = await send(action, payload);
    requireValue(requested === generation, action === 'goto' ? stale : unconfirmed);
    if (action === 'apply') requireValue(reply.count === count, unconfirmed);
    if (action === 'reference' || action === 'number') requireValue(reply.changed === true, unconfirmed);
    if (action === 'update') requireValue(typeof reply.changed === 'boolean', unconfirmed);
    if (action === 'goto') requireValue(reply.target === fields.target);
    return reply;
  }

  return Object.freeze({
    refresh, search, chooseNotation, prepare, reset,
    discardPreview() { proposal++; pending = null; },
    get snapshot() { return scan; },
    async apply(preview) {
      requireValue(pending && pending.preview === preview);
      return finish('apply', { plan: pending.key }, preview.total);
    },
    async goto(item) {
      requireValue(scan?.items.includes(item) && item.omml);
      return finish('goto', { target: item.id });
    },
    async number(scheme) {
      requireValue(scan && !scan.numbering.addError, scan?.numbering.addError || stale);
      const plan = numberingPlan(scan, scheme);
      requireValue(!plan.changed || !scan.numbering.targets.length, 'Сначала нажмите «Обновить номера».');
      requireValue(!plan.addError, plan.addError);
      return finish('number', scheme === undefined ? {} : { scheme });
    },
    async reference(target) {
      requireValue(scan?.numbering.targets.includes(target));
      requireValue(!scan.numbering.linkError, scan.numbering.linkError);
      const { problem } = numberingPlan(scan);
      requireValue(!problem, problem);
      return finish('reference', { target: target.target });
    },
    async update(scheme) {
      requireValue(scan && !scan.numbering.updateError, scan?.numbering.updateError || stale);
      const { problem } = numberingPlan(scan, scheme);
      requireValue(!problem, problem);
      return finish('update', scheme === undefined ? {} : { scheme });
    },
  });
}
