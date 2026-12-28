import { check, limits } from './archive.js';
import { asOmml, fragmentRange, isProperty, structuralRestriction } from './math.js';
import { notationReader } from './notation.js';
import { styleInfo } from './style.js';

const targets = new WeakMap();
const symbolPattern = /^[\p{L}\p{Nd}\p{Sm}+\-*/=]$/u;
const identifier = /^[\p{L}\p{M}\p{N}\p{Cf}_]$/u;
const mark = /^[\p{M}\p{Cf}\p{Emoji_Modifier}]$/u;
const number = /^\p{Nd}$/u;
const separator = /^[.,\u066b\u066c\u00a0\u2009\u202f]$/u;
const partial = 'Часть слова, числа или составного обозначения.';
const hasRole = (unit, q) =>
  (!q.role || unit.role === q.role || (q.within && unit.roles.includes(q.role))) &&
  (!q.shape || unit.shape === q.shape || (q.within && unit.containers.includes(q.shape)));

export function verifySymbol(text) {
  check(typeof text === 'string' && symbolPattern.test(text) && !/\p{Default_Ignorable_Code_Point}/u.test(text),
    'Введите один математический знак, букву или цифру.');
}

function previousContent(node) {
  let n = node.previousSibling;
  while (n && (n.nodeType !== 1 || isProperty(n))) n = n.previousSibling;
  return n;
}

// Смена оформления между соседними m:r не разрывает слово или число.
// Граница аргумента, напротив, начинает новую последовательность.
function runPositions(runs) {
  const positions = new Map();
  let chars = [], previous;
  for (const run of runs) {
    if (previousContent(run.node) !== previous) chars = [];
    const start = chars.length;
    for (const char of run.text) chars.push(char);
    positions.set(run, { chars, start, end: chars.length });
    previous = run.node;
  }
  return positions;
}

function splitsToken(chars, at) {
  if (at <= 0 || at >= chars.length) return false;
  const left = chars[at - 1], right = chars[at];
  if (mark.test(right) || (identifier.test(left) && identifier.test(right))) return true;
  if (separator.test(right)) return number.test(left) && number.test(chars[at + 1]);
  if (separator.test(left)) return number.test(chars[at - 2]) && number.test(right);
  return false;
}

function* symbolMatches(record, query) {
  const { doc, math } = record;
  const positions = runPositions(math.runs);
  const wanted = query.symbol;
  for (const unit of math.runs) {
    if (!hasRole(unit, query) || (wanted && !query.similar && !unit.text.includes(wanted))) continue;
    const { chars, start: first, end } = positions.get(unit);
    let cursor = first;
    for (const node of unit.leaves) {
      const { openEnd, contentEnd } = doc.span(node);
      const raw = doc.text.slice(openEnd, contentEnd);
      // A reference such as &#x1D447; occupies one Unicode position in the
      // run and several characters in XML. Only that original span is edited.
      const pieces = Array.from(raw.matchAll(/&[^;]+;|\r\n|./gsu));
      if (pieces.length !== [...node.textContent].length) {
        cursor += [...node.textContent].length;
        continue;
      }
      for (const piece of pieces) {
        const pos = cursor++;
        const found = chars[pos];
        if (!wanted && !/^\p{L}$/u.test(found)) continue;
        const exact = !wanted || found === wanted;
        if (!exact && (!query.similar || found.normalize('NFKC') !== wanted.normalize('NFKC'))) continue;
        const inWord = splitsToken(chars, pos) || splitsToken(chars, pos + 1);
        if (inWord && !query.includeSkipped) continue;
        const reason = unit.reason || (inWord ? partial :
          exact ? '' : 'Совпадение только после нормализации Unicode.');
        const start = openEnd + piece.index;
        yield {
          unit, matched: found, reason,
          symbol: { start, end: start + piece[0].length },
          fragment: end - first === 1 && unit.leaves.length === 1 ? fragmentRange(doc, unit) : null,
        };
      }
    }
  }
}

function treeKey(tree) {
  return JSON.stringify(tree, (_key, value) => {
    if (!value || Array.isArray(value) || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
}

function pattern(query, core) {
  if (!query.fragment) return null;
  check(!query.symbol, 'Выберите поиск по символу или по выражению.');
  check(core?.parseFormula, 'Для поиска по выражению нужен редактор формул.');
  const result = core.parseFormula(query.fragment, query.format || 'auto');
  check(!result.warnings.length, 'Уточните выражение. Его структура распознана не полностью.');
  const key = treeKey(result.tree);
  const cache = new Map();
  return unit => {
    const source = asOmml(unit);
    if (cache.has(source)) return cache.get(source);
    let match = false;
    try {
      const parsed = core.parseFormula(source, 'omml');
      match = !parsed.warnings.length && key === treeKey(parsed.tree);
    } catch {
      // Opaque structures are still available in the inventory and text search.
    }
    if (cache.size < 512 && source.length <= 2048) cache.set(source, match);
    return match;
  };
}

function* unitMatches(record, query, matches) {
  const { doc, math } = record;
  if (!math) {
    if (query.notation) return;
    if (!query.role && !query.shape && !query.symbol && !query.fragment) yield { matched: record.item.text };
    return;
  }
  if (query.symbol || query.notation === 'symbols') {
    yield* symbolMatches(record, query);
    return;
  }
  const seen = new Set();
  const positions = matches && runPositions(math.runs);
  for (const unit of math.units) {
    if (!hasRole(unit, query)) continue;
    if (query.notation === 'repeats') {
      if (unit.type !== 'shape' || (query.shape && query.shape !== unit.shape)) continue;
    } else if (!matches) {
      const target = query.role && query.role !== 'formula' ? 'argument' : query.shape ? 'shape' : 'formula';
      if (unit.type !== target) continue;
      if (target === 'shape' && unit.shape !== query.shape) continue;
    }
    const fragment = fragmentRange(doc, unit);
    const key = fragment ? fragment.start + ':' + fragment.end : doc.span(unit.node).start;
    if (seen.has(key) || (matches && !matches(unit))) continue;
    let reason = unit.reason;
    if (unit.type === 'run') {
      const { chars, start, end } = positions.get(unit);
      if (splitsToken(chars, start) || splitsToken(chars, end)) {
        if (!query.includeSkipped) continue;
        reason = partial;
      }
    }
    seen.add(key);
    const matched = unit.type === 'formula' ? math.text : unit.node.textContent.trim();
    yield { unit, matched, fragment: unit.type === 'formula' ? null : fragment, reason };
  }
}

function filter(item, q) {
  const fields = ['kind', 'story', 'place', 'part', 'sectionId', 'number', 'paragraph', 'ordinal', 'table',
    'row', 'column', 'note', 'field', 'objectId'];
  return fields.every(key => q[key] == null || q[key] === '' || String(item[key]) === String(q[key])) &&
    (!q.shape || item.shapes.includes(q.shape));
}

export function search(index, query, core, owner, revision) {
  const q = { ...query };
  for (const key of ['symbol', 'fragment', 'text']) {
    check(q[key] == null || (typeof q[key] === 'string' && q[key].length <= 8192), 'Слишком длинный запрос.');
  }
  if (q.style !== undefined) {
    check(typeof q.style === 'string' && /^#[0-9a-f]{6}$/i.test(q.style), 'Укажите цвет в формате #RRGGBB.');
    check(!q.symbol && !q.fragment && !q.role && !q.shape && (!q.kind || q.kind === 'formula'),
      'Для оформления выберите целые формулы.');
    q.kind = 'formula';
  }
  if (q.notation != null) {
    check((q.notation === 'symbols' || (q.notation === 'repeats' && !q.symbol)) &&
      !q.fragment && q.style === undefined, 'Проверьте режим поиска обозначений.');
    q.kind = 'formula';
  }
  const describeNotation = q.notation ? notationReader() : null;
  if (q.symbol) verifySymbol(q.symbol);
  const matches = pattern(q, core);
  const results = [];
  for (const record of index.records.values()) {
    const { item, math, doc } = record;
    if (!filter(item, q)) continue;
    const formula = math && fragmentRange(doc, math.units[0]);
    let wholeRestriction;
    for (const { unit, symbol, fragment, reason, matched } of unitMatches(record, q, matches)) {
      if (q.text && !matched.includes(q.text)) continue;
      check(results.length < limits.objects * 2, 'Слишком много совпадений. Уточните раздел или запрос.');
      const readOnly = item.readOnly || reason ||
        (q.notation === 'repeats' ? 'Повтор выражения доступен для просмотра.' : '');
      let style;
      if (q.style) {
        const info = styleInfo(record, q.style);
        style = Object.freeze({ ...info, reason: readOnly || info.reason });
      }
      let partRestriction;
      const at = symbol?.start ?? (unit ? doc.span(unit.node).start : 0);
      const hit = Object.freeze({
        ...item, id: item.id + '.' + at, readOnly, matched, role: unit?.role ?? null,
        roles: Object.freeze(unit?.roles ?? []), shape: unit?.shape ?? null,
        ...(style ? { style } : {}),
        ...(describeNotation ? { notation: describeNotation(unit, symbol, matched, doc) } : {}),
        canReplace: !readOnly && !!symbol,
        get formulaRestriction() {
          if (style) return readOnly || 'Для замены откройте формулу вне режима оформления.';
          return readOnly || (wholeRestriction ??= structuralRestriction(math.units[0], formula, core));
        },
        get fragmentRestriction() {
          return readOnly || (partRestriction ??= structuralRestriction(unit, fragment, core));
        },
        get canReplaceFragment() { return !this.fragmentRestriction; },
        get canReplaceFormula() { return !this.formulaRestriction; },
        get fragmentOmml() { return fragment ? asOmml(unit) : null; },
      });
      const whole = unit?.type === 'formula' && !matches;
      targets.set(hit, { owner, revision, symbol, fragment, formula, whole });
      results.push(hit);
    }
  }
  return Object.freeze(results);
}

export function resolve(hit, owner, revision) {
  const target = targets.get(hit);
  check(target && target.owner === owner && target.revision === revision,
    'Совпадение устарело или относится к другому документу. Повторите поиск.');
  check(!hit.readOnly, hit.readOnly);
  return target;
}
