import { editableText, matchesVisualMatrices, matrixCursorShift } from './draft.js';

// The field receives only trusted preview text (null disables editing), a
// selection and an optional matrix verifier. No draft, context or history
// crosses this boundary. show() is silent, read() reports changes once.
/**
 * @typedef {{ranges:number[][], direction?:string}} Selection
 * @typedef {{source:string, warning?:string, selection:Selection}} FieldEdit
 * @typedef {{input:()=>void, select:(value:Selection)=>void,
 *   start:()=>void, end:(cancelled:boolean)=>void}} FieldEvents
 * @typedef {{listen:(events:FieldEvents)=>void, read:()=>FieldEdit|undefined,
 *   show:(text:string|null, selection?:Selection, verify?:(expanded:string)=>boolean)=>void}} EditingField
 */
/** @param {EditingField} field */
export function connectField(session, field, changed, refresh) {
  let displayed = -1;

  function show() {
    if (session.composing || displayed === session.revision) return;
    const {draft, selection} = session.current;
    const base = draft.appearance?.base ?? draft;
    const verify = base.matrices?.length ? expanded => matchesVisualMatrices(base,expanded) : undefined;
    field.show(editableText(base), structuredClone(selection), verify);
    displayed = session.revision;
  }

  function flush() {
    if (session.composing) return;
    const edit = field.read();
    if (!edit) return;
    const {draft:previous, view} = session.current;
    session.edit(edit.source,true,view,edit.warning);
    const {draft} = session.current;
    const sourceOnly = (draft.appearance?.base ?? draft).preview === null;
    const shift = matrixCursorShift(previous,draft);
    const {selection} = edit;
    session.select(shift ? {...selection,ranges:selection.ranges.map(r=>r.map(offset=>offset+shift))} : selection);
    // An ordinary edit is already visible. Replacing it would reset typing
    // mode, shortcuts and the live caret.
    if (!draft.promoted && !sourceOnly && !shift) displayed = session.revision;
    show();
    changed(sourceOnly);
  }

  // The field can change synchronously and deliver input in a later task.
  // Read before taking the snapshot and again before accepting a reply.
  function checkpoint() {
    flush();
    const current = session.checkpoint();
    return () => {
      if (!current()) return false;
      flush();
      return current();
    };
  }

  field.listen({
    input:flush,
    select:session.select,
    start() {
      flush();
      if (session.beginComposition('field')) refresh();
    },
    end(cancelled) {
      if (!session.endComposition('field')) return;
      if (cancelled) {
        // Some fields delete the selection on compositionstart.
        displayed = -1;
        show();
      } else flush();
      refresh();
    },
  });
  show();
  return {show,flush,checkpoint};
}
