import {style} from '../core/tree.js';
import {serializeFormula} from '../core/index.js';
import {makeDraft} from './draft.js';
import {unique} from '../core/model.js';
import {faces} from '../contracts/input.js';

// Replacing the complete contents of a single styled atom can return a bare
// symbol even though the renderer kept the atom's style. Restore only that
// exact, unambiguous case; a quick-input edit is always a new source.
export function retainSingleStyle(previous, next) {
  if (!previous.ready || previous.tree.type !== 'style' || !next.ready || next.tree.type !== 'symbol') return next;
  let atom = previous.tree;
  const layers = [];
  while (atom.type === 'style') {
    layers.push(atom);
    atom = atom.body;
  }
  if (atom.type !== 'symbol' || [...atom.value].length !== 1) return next;
  // OMML and MathML may put both properties on one atom. The LaTeX writer
  // nests the face inside the color. Build that exact shape for the edited
  // atom so saving it can still require strict equality with the parsed text.
  const tree = layers.reduceRight((body, {variant, color}) =>
    variant && color ? style(style(body, variant), null, color) : style(body, variant, color), next.tree);
  const output = serializeFormula(tree, 'latex');
  const draft = makeDraft(output.text, 'latex', {
    context:next.context, tree, warnings:unique(next.warnings, output.warnings),
  });
  return {...draft, promoted:true};
}

// Overrides apply to one dimension at a time. Never modify the source tree:
// changing the global foreground must retain local faces and vice versa.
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
  if (variant) body = style(body, variant);
  if (color) body = style(body, null, color);
  return body;
}

// MathLive normalizes \mathbf to \bm and can omit styling entirely when
// replacing one symbol. Keep the user's choice alongside every history entry.
// Only the unoverridden base is ever round-tripped through the editable field.
export function decorate(base, {variant = null, color = null} = {}) {
  if (variant !== null && !faces.includes(variant) ||
      color !== null && (typeof color !== 'string' || !/^#[a-fA-F0-9]{6}$/.test(color))) {
    throw new Error('Проверьте начертание и цвет формулы.');
  }
  if (!variant && !color) return base;
  const appearance = {base, variant, color};
  if (!base.ready) return {...base, appearance};
  const tree = withAppearance(base.tree, appearance);
  const output = serializeFormula(tree, 'omml');
  const draft = makeDraft(output.text, 'omml', {
    context:base.context, tree, warnings:unique(base.warnings, base.previewWarnings, output.warnings),
  });
  return {...draft, appearance, promoted:base.promoted};
}

export function appearanceSnapshot(draft) {
  if (!draft.appearance) return null;
  const {base, color, variant} = draft.appearance;
  return {variant, color, base:{
    source:base.source, format:base.format, warnings:unique(base.warnings, base.previewWarnings),
  }};
}
