import {style} from '../core/tree.js';
import {serializeFormula} from '../core/index.js';
import {makeDraft, unique} from './model.js';

const faces = ['normal', 'bold', 'italic', 'bold-italic'];

// Translate only commands in the trusted renderer dialect. In MathLive 0.111
// \bm is upright bold, \mathbfit is bold italic and \mathnormal is italic.
// Tokenize escaped backslashes too, so a matrix row separator is not a command.
const fieldCommands = { '\\boldsymbol':'\\mathbfit' };
const modelCommands = { '\\bm':'\\mathbf', '\\mathbfit':'\\boldsymbol', '\\mathnormal':'\\mathit' };
const translate = (text, map) => text.replace(/\\(?:[A-Za-z]+|.)/gsu, command => map[command] ?? command);
export const toField = text => translate(text, fieldCommands);
// MathLive uses text-only spellings after a visual edit. In particular \!
// represents a literal exclamation inside \text but spacing in mathematics.
// Preserve the latter and never decode arbitrary commands from the source.
const textSymbols = {
  '\\!':'!', '\\euro':'€', '\\textsterling':'£', '\\ldots':'…', '\\textbullet':'•',
};
export function fromField(text) {
  const value = translate(text, modelCommands);
  if (!value.includes('\\text{')) return value;
  let depth = 0;
  return value.replace(/\\text\{|\\(?:[A-Za-z]+|.)|[{}]/gsu, token => {
    if (token === '\\text{' || depth && token === '{') depth++;
    else if (depth && token === '}') depth--;
    return depth ? textSymbols[token] ?? token : token;
  });
}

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

export function installFieldAppearance(field) {
  // MathLive's public content part contains glyphs with their own font and
  // color declarations. Scope this override to the one editor shadow tree.
  // Leave the size fonts of radical signs, stretchy delimiters and sums alone.
  // Match actual atoms. Composite signs such as ≠ use private glyphs under
  // a parent atom and require the original math font for those components.
  const glyphs = '.ML__mathit,.ML__cmr,.ML__mathbf,.ML__mathbfit,.ML__bb,.ML__cal,.ML__script,.ML__frak,.ML__sans,.ML__tt';
  const sheet = document.createElement('style');
  sheet.textContent = `
    :host([data-fw-color]) .ML__base, :host([data-fw-color]) .ML__base span {
      color:var(--fw-color)!important;
    }
    :host([data-fw-face]) .ML__base [data-atom-id]:is(${glyphs},.ML__text,.ML__ams) {
      font-weight:var(--fw-weight)!important;
      font-style:var(--fw-slant)!important;
    }
    :host([data-fw-face]) .ML__base [data-atom-id]:is(${glyphs}) {
      font-family:KaTeX_Main,"Cambria Math",serif!important;
    }
    @media (forced-colors:active) {
      :host .ML__container {
        --_caret-color:CanvasText;
        --_placeholder-color:CanvasText;
        --_selection-color:HighlightText;
        --_selection-background-color:Highlight;
      }
      :host .ML__base {--fw-color:CanvasText}
      :host .ML__base, :host .ML__base span {color:CanvasText!important}
      :host .ML__frac-line::after, :host .ML__sqrt-line::before, :host .ML__sqrt-line::after {
        background:currentColor!important;
      }
      :host(:focus) .ML__selection {forced-color-adjust:none;background:Highlight!important}
      :host(:focus) .ML__base .ML__selected, :host(:focus) .ML__base .ML__selected span {
        color:HighlightText!important;
      }
    }
  `;
  field.shadowRoot.append(sheet);
  return appearance => {
    const {variant, color} = appearance ?? {};
    field.toggleAttribute('data-fw-face', !!variant);
    field.toggleAttribute('data-fw-color', !!color);
    field.style.setProperty('--fw-color', color ?? '');
    field.style.setProperty('--fw-slant', variant?.includes('italic') ? 'italic' : 'normal');
    field.style.setProperty('--fw-weight', variant?.includes('bold') ? '700' : '400');
  };
}
