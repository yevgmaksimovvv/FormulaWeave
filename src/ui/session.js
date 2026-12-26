import { serializeFormula } from '../core/index.js';
import { appearanceSnapshot, decorate, fromField, retainSingleStyle } from './appearance.js';
import { emptyDraft, failedDraft, formats, makeDraft, project, unique } from './model.js';

// Switching a representation never replaces the authoritative tree. History stores
// references to immutable drafts, including the exact original spelling and context.
export function createSession() {
  let state = {draft:emptyDraft(), view:'auto', saved:null};
  let revision = 0;
  const past = [], future = [];

  function record(next) {
    past.push(state);
    let chars = 0;
    for (let i=past.length-1; i>=0; i--) {
      chars += past[i].draft.source.length;
      if (past.length-i > 160 || chars > 800000) {
        past.splice(0,i+1);
        break;
      }
    }
    future.length = 0;
    state = next;
    revision++;
  }

  function travel(from, to) {
    if (!from.length) return false;
    to.push(state);
    state = from.pop();
    revision++;
    return true;
  }

  function edit(source, visual = false, view = state.view, textWarning = '', replaceAll = false) {
    const {saved} = state;
    // The quick input is an explicit replacement of the displayed source.
    // Only the visual field edits the base under the toolbar's overrides.
    const appearance = visual ? state.draft.appearance : null;
    const draft = appearance?.base ?? state.draft;
    const format = visual ? 'mathlive' : view;
    const derived = visual ? draft.format !== 'latex' : view !== 'auto' && view !== draft.format;
    const keep = draft.tree && draft.ready && (derived || (visual && (textWarning || draft.warnings.length || draft.previewWarnings.length)));
    const carry = source.trim() && (visual || derived) && draft.ready
      ? unique(draft.provenance, visual?draft.previewWarnings:project(draft,view).warnings) : [];
    const warnings=source.trim()?unique(state.losses??[],carry,textWarning):[];
    let next;
    try {
      // A full replacement of the original quick input can start a new
      // formula. Drop only the previous text-mapping warning, only if no
      // text survives. Other warnings and prior history remain intact.
      if (replaceAll && !visual && !derived && !draft.appearance && state.textWarning &&
          source.trim()!==draft.source.trim()) {
        const losses=warnings.filter(item=>item!==state.textWarning);
        const fresh=makeDraft(source,format,{context:draft.context,warnings:losses});
        if(fresh.ready && !fresh.kinds.has('text')) {
          record({draft:fresh,view,pinned:state.pinned,saved:losses.length?saved:null,losses});
          return;
        }
      }
      next = makeDraft(visual ? fromField(source) : source, format, {context:draft.context,warnings},visual);
      if (visual) next = retainSingleStyle(draft, next);
      if (appearance) next = decorate(next, appearance);
    } catch (error) {
      next = failedDraft(source, visual?'latex':view, error, draft.context);
      if (appearance) next = decorate(next, appearance);
    }
    const pinned=visual && view==='auto' || state.pinned && view==='latex';
    record({
      draft:next, view:pinned || visual && next.kind==='invalid'?'latex':view, pinned,
      saved:saved ?? (keep ? draft : null),losses:warnings,
      textWarning:source.trim() ? textWarning || state.textWarning : '',
    });
  }

  function load(draft, view=['mathml','omml'].includes(draft.format)?'latex':'auto') {
    if(view!=='auto' && !Object.hasOwn(formats,view)) throw Error('Выберите формат ввода.');
    project(draft,view);
    record({draft,view,saved:null});
  }
  function setDraft(source, format = 'auto', options = {}) {
    const draft = decorate(makeDraft(source,format,options), options.appearance);
    const linear=['latex','ascii','unicodemath'].includes(format);
    load(draft,options.viewFormat??(linear && !draft.appearance?format:undefined));
  }
  function setAppearance(options) {
    if (!state.draft.ready) throw Error(state.draft.error || 'Сначала заполните формулу.');
    const base=state.draft.appearance?.base ?? state.draft;
    const draft=decorate(base,options);
    const saved=state.saved ?? (draft!==base ? base : null);
    // Resetting the toolbar never discards a previous conversion's source.
    record({...state, draft, view:state.view==='auto'?'latex':state.view,
      saved:draft===base && saved===base ? null : saved});
  }
  function setTree(tree, options = {}) {
    const {text, warnings} = serializeFormula(tree,'omml');
    const draft = makeDraft(text,'omml',{
      context:state.draft.context, ...options, tree, warnings:[...warnings,...(options.warnings??[])],
    });
    record({draft, view:state.view==='auto'?'latex':state.view, saved:state.saved ?? (state.draft.ready?state.draft:null)});
  }
  function selectFormat(format) {
    if (format !== 'auto' && !Object.hasOwn(formats,format)) throw Error('Выберите формат ввода.');
    if (state.draft.kind==='invalid') {
      // Re-read the same incomplete text if the user corrects a mistaken format.
      edit(state.draft.source,false,format);
    } else {
      project(state.draft,format); // Check before changing the display.
      state={...state,view:format,pinned:false};
    }
  }
  function restore() {
    if (!state.saved) return false;
    const draft=state.saved;
    record({draft,view:Object.hasOwn(formats,draft.format)?draft.format:'auto',saved:null});
    return true;
  }
  // Associate a successful external write with the exact current draft. Do
  // not create a text edit, change the original source or disturb undo/redo.
  function bindDraftContext(revisionAtWrite, context) {
    if (revision !== revisionAtWrite || !state.draft.ready || state.draft.context != null ||
        typeof context !== 'string' || !context) return false;
    const draft = {...state.draft, context};
    let {saved} = state;
    if (draft.appearance) {
      // Reset and visual edits use the base of this exact styled expression.
      // Rebind a copy, never any previous entry or an unrelated saved source.
      const {base} = draft.appearance;
      const bound = {...base, context};
      draft.appearance = {...draft.appearance, base:bound};
      if (saved === base) saved = bound;
    }
    state = {...state, draft, saved};
    return true;
  }
  return {
    get current() {return state;},
    get revision() {return revision;},
    get canUndo() {return past.length>0;},
    get canRedo() {return future.length>0;},
    load, setDraft, setTree, setAppearance, selectFormat, restore, edit, bindDraftContext,
    getAppearance:()=>appearanceSnapshot(state.draft),
    clear:()=>record({draft:emptyDraft(state.draft.context),view:state.pinned?'auto':state.view,saved:null}),
    select:selection=>{state={...state,selection};},
    undo:()=>travel(past,future),
    redo:()=>travel(future,past),
  };
}
