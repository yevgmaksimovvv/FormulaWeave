import {isTemplate} from '../contracts/input.js';
import {decorate} from '../ui/appearance.js';
import {templateOutcome} from '../core/result.js';
export {withAppearance} from '../ui/appearance.js';

const review = 'До сохранения редактор предупредил о возможных потерях. Проверьте структуру и оформление.';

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

export function createFormatting(editor, makeDraft) {
  function current(draft) {
    return editor.getAppearance() ?? {base:draft, color:null, variant:null};
  }

  function apply(draft, changes) {
    requireReady(draft);
    const previous = current(draft);
    const {color, variant} = {...previous, ...changes};
    if (color === previous.color && variant === previous.variant) return;
    editor.setAppearance({color, variant});
  }

  function read(item) {
    if (!isTemplate(item)) throw Error('Проверьте формат записи в библиотеке.');
    const {source, format} = item;
    const base = makeDraft(source, format, {warnings:item.review ? [review] : []});
    requireReady(base);
    const draft = decorate(base, item);
    requireReady(draft);
    return {base, draft, outcome:templateOutcome};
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
    const {base} = read(item);
    // A template has neither a target document nor a Word selection.
    editor.setDraft(base.source, base.format, {
      context:null, warnings:base.warnings, appearance:{variant:item.variant, color:item.color},
    });
  }
  return {current, apply, capture, read, insert};
}
