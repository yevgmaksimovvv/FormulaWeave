/** @import { FormulaNode } from '../contracts/tree.js' */
/** @import { SourceRange, SourceSnapshot, SourceTrace, SourceUnit } from '../contracts/source.js' */

/** @typedef {(source: string, trace: SourceTrace) => Pick<SourceSnapshot, 'tree' | 'warnings'>} Reader */
/** @typedef {{start: number, end: number, grouped?: boolean}} Span */
/** @typedef {Span & {nodeId: number}} Address */

// Ключ — позиция UTF-16 на границе графемы. Не выдаём позиции внутри
// суррогатной пары, составного знака или CRLF.
/** @param {string} source */
function byteOffsets(source) {
  const bytes = new Int32Array(source.length + 1).fill(-1);
  let total = 0;
  for (const { index, segment } of new Intl.Segmenter('und').segment(source)) {
    bytes[index] = total;
    for (const char of segment) {
      const code = char.codePointAt(0) ?? 0;
      total += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    }
  }
  bytes[source.length] = total;
  return bytes;
}

/** @param {object} value */
function freezeTree(value) {
  for (const child of Object.values(value)) {
    if (child && typeof child === 'object') freezeTree(child);
  }
  Object.freeze(value);
}

/** @param {string} source @param {Reader} read @returns {SourceSnapshot} */
export function snapshot(source, read) {
  return build(source, read).snapshot;
}

/** @param {string} source @param {Reader} read @returns {{snapshot: SourceSnapshot, editable: Address[]}} */
function build(source, read) {
  const version = crypto.randomUUID();
  /** @type {Map<FormulaNode, Span>} */
  const spans = new Map();
  const { tree, warnings } = read(source, {
    node: (node, start, end) => spans.set(node, { start, end }),
    exponent(node, start, end, grouped) {
      const span = spans.get(node);
      if (span && span.start === start && span.end === end) span.grouped = grouped;
    },
  });
  if (tree) freezeTree(tree);
  const bytes = byteOffsets(tree ? source : '');
  /** @type {Map<FormulaNode, Address>} */
  const addresses = new Map();
  /** @type {Address[]} */
  const editable = [];
  if (tree) for (const [node, span] of spans) {
    const { start, end } = span;
    if (!(bytes[start] >= 0 && bytes[end] >= 0 && start < end)) continue;
    // Удалённый комментарий мог склеить две части числа.
    if (node.type === 'symbol' && node.kind === 'number' && source.slice(start, end) !== node.value) continue;
    const address = { ...span, nodeId: addresses.size };
    addresses.set(node, address);
    if (span.grouped !== undefined) editable.push(address);
  }

  /** @param {Address} address @param {SourceUnit} unit @returns {SourceRange} */
  function range({ nodeId, start, end }, unit) {
    if (unit === 'utf8') {
      start = bytes[start];
      end = bytes[end];
    }
    return Object.freeze({ version, nodeId, unit, start, end });
  }

  /** @type {SourceSnapshot} */
  const current = {
    version, source, tree, warnings: Object.freeze(warnings),
    rangeOf(node, unit) {
      const address = addresses.get(node);
      return address && (unit === 'utf8' || unit === 'utf16') ? range(address, unit) : null;
    },
    exponentRangeOf(node, unit) {
      const address = addresses.get(node);
      return address?.grouped !== undefined && (unit === 'utf8' || unit === 'utf16') ? range(address, unit) : null;
    },
    replaceExponent(target, expected, digits) {
      if (target?.version !== version) return { ok: false, reason: 'stale' };
      const { unit, nodeId, start, end } = target;
      if ((unit !== 'utf8' && unit !== 'utf16') || !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) || start < 0 || start >= end || !Number.isSafeInteger(nodeId)) {
        return { ok: false, reason: 'invalid' };
      }
      const matches = editable.filter(address => {
        const left = unit === 'utf8' ? bytes[address.start] : address.start;
        const right = unit === 'utf8' ? bytes[address.end] : address.end;
        return left >= start && right <= end;
      });
      if (matches.length > 1) return { ok: false, reason: 'ambiguous' };
      const address = matches[0];
      if (!address || address.nodeId !== nodeId) return { ok: false, reason: 'unmapped' };
      const exact = range(address, unit);
      if (exact.start !== start || exact.end !== end) return { ok: false, reason: 'unmapped' };
      const before = source.slice(address.start, address.end);
      if (expected !== before) return { ok: false, reason: 'mismatch' };
      if (typeof digits !== 'string' || !/^[0-9]+$/.test(digits)) return { ok: false, reason: 'invalid' };

      const wrap = !address.grouped && digits.length > 1;
      const insert = wrap ? '{' + digits + '}' : digits;
      const next = build(source.slice(0, address.start) + insert + source.slice(address.end), read);
      const position = address.start + Number(wrap);
      if (!next.editable.some(a => a.start === position && a.end === position + digits.length)) {
        return { ok: false, reason: 'unmapped' };
      }
      return {
        ok: true, snapshot: next.snapshot,
        undo(active) {
          if (active !== next.snapshot) return { ok: false, reason: 'stale' };
          return { ok: true, snapshot: snapshot(source, read) };
        },
      };
    },
  };
  return { snapshot: Object.freeze(current), editable };
}
