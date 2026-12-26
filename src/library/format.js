import {style} from '../core/tree.js';
import {serializeFormula} from '../core/index.js';

const review = 'До сохранения редактор предупредил о возможных потерях. Проверьте структуру и оформление.';

// A new foreground supersedes inner foregrounds, but never changes an
// existing face. A new face behaves symmetrically. Keep the original intact.
export function withAppearance(tree, {variant, color}) {
  if (!variant && !color) return tree;
  function adjust(node) {
    if (node == null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(adjust);
    if (node.type === 'style') {
      const body = adjust(node.body);
      const face = variant ? null : node.variant;
      const tint = color ? null : node.color;
      return face || tint ? style(body, face, tint) : body;
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, adjust(value)]));
  }
  let body = adjust(tree);
  // Match LaTeX and MathLive's nested color/face groups.
  if (variant) body = style(body, variant);
  if (color) body = style(body, null, color);
  return body;
}

function identical(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' ||
      Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every(key => Object.hasOwn(b, key) && identical(a[key], b[key]));
}

function requireReady(draft) {
  if (!draft.ready) throw new Error(draft.error || 'Сначала заполните формулу.');
}

// The identity belongs to a history entry, not its contents or a document.
// Two equal-looking formulas can have different underlying source strings.
export function createFormatting(editor, makeDraft) {
  const originals = new WeakMap();

  function current(draft) {
    const saved = originals.get(editor.getDraftKey());
    if (saved) return saved;
    const {source, format, tree, warnings} = draft;
    return {base:{source, format, tree, warnings}, color:null, variant:null};
  }

  function apply(draft, changes) {
    requireReady(draft);
    const previous = current(draft);
    const next = {...previous, ...changes};
    const {base, color, variant} = next;
    if (color === previous.color && variant === previous.variant) return;
    if (color || variant) {
      editor.setTree(withAppearance(base.tree, next), {context:draft.context, warnings:base.warnings});
      originals.set(editor.getDraftKey(), next);
    } else {
      editor.setDraft(base.source, base.format, {
        context:draft.context, tree:base.tree, warnings:base.warnings, viewFormat:draft.viewFormat,
      });
    }
  }

  function read(item) {
    const {source, format, variant, color} = item;
    const base = makeDraft(source, format, {warnings:item.review ? [review] : []});
    requireReady(base);
    if (!color && !variant) return {base, draft:base};
    const tree = withAppearance(base.tree, item);
    const output = serializeFormula(tree, 'omml');
    const draft = makeDraft(output.text, 'omml', {tree, warnings:[...base.warnings, ...output.warnings]});
    requireReady(draft);
    return {base, draft};
  }

  function capture(draft) {
    requireReady(draft);
    const {base, color, variant} = current(draft);
    const item = {source:base.source, format:base.format, variant, color};
    const reconstructed = read(item);
    if (!identical(draft.tree, reconstructed.draft.tree)) {
      throw new Error('Исходник и формула различаются. Проверьте запись в редакторе перед сохранением.');
    }
    // A prior visual edit or conversion may have had a loss warning that a
    // fresh parse cannot reproduce. Retain the risk, not arbitrary host text.
    const repeated = new Set([...reconstructed.base.warnings, ...(reconstructed.base.previewWarnings ?? [])]);
    if (base.warnings.some(message => !repeated.has(message))) item.review = true;
    return item;
  }

  function insert(item) {
    const {base, draft} = read(item);
    // A template has neither a target document nor a Word selection.
    const options = {context:null, warnings:draft.warnings};
    if (base !== draft) options.tree = draft.tree;
    editor.setDraft(draft.source, draft.format, options);
    if (base !== draft) originals.set(editor.getDraftKey(), {base, variant:item.variant, color:item.color});
  }
  return {current, apply, capture, read, insert};
}
