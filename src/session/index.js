import { parseFormula, serializeFormula } from '../core/index.js';
import { appearanceSnapshot, decorate, retainSingleStyle } from './appearance.js';
import { emptyDraft, failedDraft, makeDraft } from './draft.js';
import { formats, project } from './projection.js';
import { unique } from '../core/model.js';
import { fromField } from './dialect.js';
import { unitEdit } from './units.js';

// Switching a representation never replaces the authoritative tree. History stores
// references to immutable drafts, including the exact original spelling and context.
export function createSession(initialReading = 'fraction') {
  const preference = initialReading === 'slash' ? 'slash' : 'fraction';
  let state = {draft:emptyDraft(), view:'auto', saved:null, preference};

  // Accept a slash alternative only if the two readers agree on everything
  // else. Escaping / in ASCII preserves keyboard constructs such as sqrt,
  // which a blind switch to LaTeX would silently turn into four letters.
  function read(draft, automatic) {
    const {source, format, context, ready, appearance} = draft;
    if (automatic && ready && !appearance && ['ascii','unicodemath'].includes(format) && draft.preview &&
        draft.kinds.has('fraction') && source.includes('/') && !source.includes('\\')) {
      try {
        const literal = parseFormula(source.replaceAll('/', '\\/'), format);
        const slash = makeDraft(source,'latex',{context,warnings:draft.provenance});
        if (slash.ready && slash.preview && JSON.stringify(literal.tree) === JSON.stringify(slash.tree)) {
          const samples = {fraction:project(draft,'mathml').text, slash:project(slash,'mathml').text};
          const readings = {fraction:draft, slash, samples};
          return {readings, draft:readings[state.preference]};
        }
      } catch { /* An optional alternative cannot invalidate the normal reading. */ }
    }
    return {draft};
  }
  function chooseReading(name) {
    const {readings, draft, saved} = state;
    if (composing || !readings || !['fraction','slash'].includes(name) || readings[name].format === draft.format) return false;
    const next = readings[name];
    record({...state, draft:next, view:'auto', pinned:false, selection:undefined,
      preference:name, inputFormat:'auto',
      savedReading:!saved || state.savedReading,
      saved:saved === next ? null : saved ?? draft});
    return true;
  }
  let revision = 0;
  const past = [], future = [];

  // An IME candidate belongs to its input until commit. A request made
  // before composition must expire even when the candidate is cancelled.
  let composing = null, compositionId = 0;
  function beginComposition(input) {
    if (composing || !input) return false;
    composing = input;
    compositionId++;
    return true;
  }
  function endComposition(input) {
    if (!composing || composing !== input) return false;
    composing = null;
    return true;
  }
  function checkpoint() {
    const version = revision, id = compositionId, context = state.draft.context;
    const pending = !!composing;
    return () => !pending && id === compositionId && version === revision && context === state.draft.context;
  }
  function requireCommitted() {
    if (composing) throw Error('Завершите ввод символа.');
  }
  function record(next) {
    requireCommitted();
    past.push(state);
    let chars = 0;
    for (let i=past.length-1; i>=0; i--) {
      chars += past[i].draft.source.length;
      if (past.length-i > 160 || chars > 800000) {
        // A single invalid paste can itself exceed the aggregate budget.
        // Keep one undo for a confirmed replacement, never the older entries.
        past.splice(0,Math.min(i+1,past.length-1));
        break;
      }
    }
    future.length = 0;
    // A display format assigned by a projection must never silently become
    // the reader for a subsequent paste, or outlive the displayed format.
    const inputFormat = state.inputFormat === next.view ? state.inputFormat : 'auto';
    state = {preference:state.preference, inputFormat, ...next};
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
    requireCommitted();
    // A previous interpretation belongs to that exact input, not a later expression.
    const saved = state.savedReading && !visual && source !== state.draft.source ? null : state.saved;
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
          record({...read(fresh,format==='auto'),view,pinned:state.pinned,saved:losses.length?saved:null,losses});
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
      ...read(next,format==='auto'), view:pinned || visual && next.kind==='invalid'?'latex':view, pinned,
      saved:saved ?? (keep ? draft : null),losses:warnings,
      textWarning:source.trim() ? textWarning || state.textWarning : '',
    });
  }

  function load(draft, view=['mathml','omml'].includes(draft.format)?'latex':'auto', automatic=false, inputFormat='auto') {
    if(view!=='auto' && !Object.hasOwn(formats,view)) throw Error('Выберите формат ввода.');
    const input=read(draft,automatic);
    project(input.draft,view);
    record({...input,view,inputFormat,saved:null});
  }
  function setDraft(source, format = 'auto', options = {}) {
    const draft = decorate(makeDraft(source,format,options), options.appearance);
    const linear=['latex','ascii','unicodemath'].includes(format);
    load(draft,options.viewFormat??(linear && !draft.appearance?format:undefined),format==='auto' && options.tree===undefined);
  }
  function applyUnit(source,start,end,value) {
    requireCommitted();
    const {draft,caret}=unitEdit(state,source,start,end,value);
    record({draft,view:draft.format,inputFormat:draft.format,
      saved:state.saved ?? (state.draft.source ? state.draft : null),
      losses:state.losses,textWarning:state.textWarning});
    return caret;
  }
  function setAppearance(options) {
    if (!state.draft.ready) throw Error(state.draft.error || 'Сначала заполните формулу.');
    const base=state.draft.appearance?.base ?? state.draft;
    const draft=decorate(base,options);
    const saved=state.saved ?? (draft!==base ? base : null);
    // Resetting the toolbar never discards a previous conversion's source.
    record({...state, draft, readings:undefined, view:state.view==='auto'?'latex':state.view,
      saved:draft===base && saved===base ? null : saved});
  }
  function setTree(tree, options = {}, exact = false) {
    // Large matrices can exceed the OMML source budget. Some single-column
    // matrices lose their final empty line in LaTeX. Require a safe spelling.
    let format='omml', encoded;
    if (exact) {
      for (format of ['latex','omml','mathml']) {
        try {
          const candidate=serializeFormula(tree,format);
          if (candidate.warnings.length) continue;
          const parsed=parseFormula(candidate.text,format);
          if (parsed.warnings.length || JSON.stringify(parsed.tree)!==JSON.stringify(tree)) continue;
          encoded=candidate;
          break;
        } catch { /* Try the next supported spelling before refusing the change. */ }
      }
      if (!encoded) throw Error('Не удалось сохранить матрицу без потерь. Исходная запись оставлена.');
    }
    const {text, warnings} = encoded ?? serializeFormula(tree,format);
    const draft = makeDraft(text,format,{
      context:state.draft.context, ...options, tree, warnings:[...warnings,...(options.warnings??[])],
    });
    const next=decorate(draft,options.appearance);
    let view=state.view==='auto'?'latex':state.view;
    if (exact) {
      try { if (project(next,view).warnings.length) view=next.format; }
      catch { view=next.format; }
    }
    record({draft:next, view, saved:state.saved ?? (state.draft.ready?state.draft:null)});
  }
  // A local recovery is independent even if the source came from Word.
  // An incomplete draft must remain editable without parsing a host address.
  function recover({source,format,variant,color}) {
    requireCommitted();
    let base;
    try { base = makeDraft(source,format,{context:null}); }
    catch (error) { base = failedDraft(source,format,error,null); }
    const draft = decorate(base,{variant,color});
    load(draft,draft.appearance && draft.ready ? 'latex' : format);
  }
  function selectFormat(format) {
    requireCommitted();
    if (format !== 'auto' && !Object.hasOwn(formats,format)) throw Error('Выберите формат ввода.');
    if (state.draft.kind==='invalid') {
      // Re-read the same incomplete text if the user corrects a mistaken format.
      edit(state.draft.source,false,format);
      state={...state,inputFormat:format};
    } else {
      project(state.draft,format); // Check before changing the display.
      state={...state,view:format,inputFormat:format,pinned:false};
    }
  }
  function restore() {
    const draft=state.saved;
    const view=Object.hasOwn(formats,draft.format)?draft.format:'auto';
    record({draft,view,inputFormat:view,saved:null});
    return true;
  }
  // Associate a successful external write with the exact current draft. Do
  // not create a text edit, change the original source or disturb undo/redo.
  function bindDraftContext(revisionAtWrite, context, expected = null) {
    if (composing || revision !== revisionAtWrite || !state.draft.ready || state.draft.context !== expected ||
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
    const readings=state.readings && {
      ...state.readings,
      fraction:{...state.readings.fraction, context},
      slash:{...state.readings.slash, context},
    };
    state = {...state, draft, saved, readings};
    return true;
  }
  // Local commands never imply permission to change a document. The
  // destination adapter owns that permission and can revoke it at any time.
  function can(command) {
    if (composing) return false;
    switch (command) {
      case 'undo': return past.length > 0;
      case 'redo': return future.length > 0;
      case 'restore': return !!state.saved;
      case 'clear': return !!(state.draft.source || state.draft.tree);
      default: return false;
    }
  }
  function run(command) {
    if (!can(command)) return false;
    switch (command) {
      case 'undo': return travel(past,future);
      case 'redo': return travel(future,past);
      case 'restore': return restore();
      case 'clear':
        record({draft:emptyDraft(state.draft.context),view:state.pinned?'auto':state.inputFormat ?? 'auto',saved:null});
        return true;
      default: return false;
    }
  }
  function select(selection) {
    if (!composing) state = {...state,selection:structuredClone(selection)};
  }
  return {
    get current() {return state;},
    get revision() {return revision;},
    get composing() {return !!composing;},
    get canUndo() {return can('undo');},
    get canRedo() {return can('redo');},
    beginComposition, endComposition, checkpoint, can, run, select,
    applyUnit, load, setDraft, setTree, setAppearance, selectFormat, edit, bindDraftContext, recover, chooseReading,
    getAppearance:()=>appearanceSnapshot(state.draft),
    restore:()=>run('restore'),
    clear:()=>run('clear'),
    undo:()=>run('undo'),
    redo:()=>run('redo'),
  };
}
