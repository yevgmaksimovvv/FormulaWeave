import { serializeFormula } from '../core/index.js';
import { emptyDraft, failedDraft, formats, makeDraft, project } from './model.js';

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

  function edit(source, visual = false, view = state.view) {
    const {draft,saved} = state;
    const format = visual ? 'mathlive' : view;
    let next;
    try {
      next = makeDraft(source, format, {context:draft.context},visual);
    } catch (error) {
      next = failedDraft(source, visual?'latex':view, error, draft.context);
    }
    const derived = visual ? draft.format !== 'latex' : view !== 'auto' && view !== draft.format;
    const keep = draft.tree && draft.ready && (derived || (visual && (draft.warnings.length || draft.previewWarnings.length)));
    record({
      draft:next, view:visual && next.kind==='invalid'?'latex':view,
      saved:saved ?? (keep ? draft : null),
    });
  }

  function load(draft, view=['mathml','omml'].includes(draft.format)?'latex':'auto') {
    if(view!=='auto' && !Object.hasOwn(formats,view)) throw Error('Выберите формат ввода.');
    project(draft,view);
    record({draft,view,saved:null});
  }
  function setDraft(source, format = 'auto', options = {}) {
    const draft = makeDraft(source,format,options);
    const linear=['latex','ascii','unicodemath'].includes(format);
    load(draft,options.viewFormat??(linear?format:undefined));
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
      state={...state,view:format};
    }
  }
  function restore() {
    if (!state.saved) return false;
    const draft=state.saved;
    record({draft,view:Object.hasOwn(formats,draft.format)?draft.format:'auto',saved:null});
    return true;
  }
  return {
    get current() {return state;},
    get revision() {return revision;},
    get canUndo() {return past.length>0;},
    get canRedo() {return future.length>0;},
    load, setDraft, setTree, selectFormat, restore, edit,
    clear:()=>record({draft:emptyDraft(state.draft.context),view:state.view,saved:null}),
    select:selection=>{state={...state,selection};},
    undo:()=>travel(past,future),
    redo:()=>travel(future,past),
  };
}
