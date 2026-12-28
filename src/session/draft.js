import { readWarnings, recordVersion } from '../contracts/input.js';
import { importWarningText } from '../core/records.js';
import { mathLiveDraftSource, parseFormula, serializeFormula } from '../core/index.js';
import { inspectTree } from '../core/inspection.js';
import { countSlots, readInput, reviewInput } from '../core/model.js';
import { matrixRestriction, previewRecord, unavailablePreview } from '../core/preview.js';

export function emptyDraft(context = null) {
  return {
    source:'', format:'auto', tree:null, ready:false, kind:'empty', error:'', context,
    slots:0, warnings:[], preview:'', previewWarnings:[],
  };
}

export function failedDraft(source, format, error, context) {
  return { ...emptyDraft(context), source, format, kind:'invalid', error:error.message };
}

// Reconstruct editable holes after Undo via the model, never by replaying the
// input string. Pick a marker absent from the model's own serialization.
function restoreSlots(tree, tex) {
  let index = 0xe000;
  while (index <= 0xf8ff && tex.includes(String.fromCharCode(index))) index++;
  if (index > 0xf8ff) return tex;
  const marker = String.fromCharCode(index);
  const decorated = JSON.parse(JSON.stringify(tree, (key, node) =>
    node?.type === 'row' && !node.children.length ?
      {type:'symbol', value:marker, kind:'identifier'} : node));
  return serializeFormula(decorated, 'mathlive').text.replaceAll(marker, '\\placeholder{}');
}

function previewFor(tree, inspection, slots) {
  const view = previewRecord(tree, inspection, slots);
  if (!slots || view.text === null) return view;
  try {
    return { ...view, text: restoreSlots(tree, view.text) };
  } catch {
    return unavailablePreview();
  }
}

// An invisible \mleft. ... \mright. pair keeps a template slot distinct
// from its neighbours while typing. The core normalizes both \left and
// \mleft to a fence. Keep a separate view for restoring the cursor on Undo.
function templateGroups(parsed, slots) {
  let promoted = false;
  const display = structuredClone(parsed.tree);
  // Only templates use the mleft spelling. Existing one-sided delimiters and
  // deliberately invisible groups in the user's expression must survive.
  const openings = parsed.source.match(/\\m?left\./g) ?? [];
  const tokens = [];
  let opening = 0;
  function visit(value) {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(visit);
    const pos = tokens.length;
    const open = value.type==='fence' && !value.left;
    const close = value.type==='fence' && !value.right;
    const template = open && openings[opening++]==='\\mleft.' && close;
    if (open) tokens.push(template);
    const result = {};
    for (const [key,child] of Object.entries(value)) result[key]=visit(child);
    if (close) tokens.push(template);
    if (!template) return result;
    const body = result.body;
    const grouped = body.type==='row' && body.children.length>1 ||
      ['script','nary','function'].includes(body.type) ||
      body.type==='symbol' && (body.kind==='operator' || [...body.value].length>1);
    if (!grouped) return body;
    tokens.pop();
    tokens.splice(pos,1);
    value.left = result.left = '(';
    value.right = result.right = ')';
    promoted = true;
    return result;
  }
  const tree = visit(display);
  // Serialize only trusted model nodes, including when a group becomes visible.
  const view = previewFor(display,inspectTree(display),slots);
  let cursor=0;
  const preview = view.text?.replace(/\\(left|right)\./g,(command,side)=>
    tokens[cursor++]?'\\m'+side+'.':command) ?? null;
  return {tree,preview,promoted};
}

export function makeDraft(source, format = 'auto', options = {}, visual = false) {
  const version = recordVersion(options);
  const { context = null, tree:provided } = options;
  const warnings = readWarnings(options.warnings === undefined ? [] : options.warnings, version)
    .map(warning => version === 1 ? importWarningText(warning) : warning.message);
  if (version === 1 && (provided !== undefined || context !== null)) throw Error('Проверьте данные формулы.');
  if (context !== null && typeof context !== 'string') throw Error('Неверная привязка формулы.');
  const parsed = readInput(source, format, provided);
  if (!parsed) return { ...emptyDraft(context), source, format };
  const { slots } = parsed;
  const extra = [];
  const group = visual && source.includes('\\mleft.') ? templateGroups(parsed,slots) : null;
  const tree = group?.tree ?? parsed.tree;
  const inspection = inspectTree(tree,!!provided);
  if (!visual && inspection.emptyLastLine &&
      (parsed.format==='mathlive' || provided && ['auto','latex'].includes(parsed.format))) {
    source=mathLiveDraftSource(source,tree);
  }
  // Show ordinary LaTeX for one-sided matrices, omitted script braces,
  // final empty rows and field-only signs such as \degree and \doubleprime.
  const explicitCases = source.includes('\\left\\{') &&
    inspection.matrices.some(({left,right})=>left==='{' && right==='');
  if (visual && (group || inspection.emptyLastLine || explicitCases || !slots && (inspection.fieldSign || /[\^_]/.test(source)))) {
    const canonical=serializeFormula(tree,'latex');
    source=slots?restoreSlots(tree,canonical.text):canonical.text;
    if (!slots) extra.push(...canonical.warnings);
  }
  const preview = visual && !matrixRestriction(inspection,slots)
    ? {text:group?.preview,warnings:[]} : previewFor(tree,inspection,slots);
  const { incomplete, ...review } = reviewInput({ ...parsed, tree }, inspection, warnings, extra);
  const kind = incomplete ? 'incomplete' : slots ? 'slots' :
    review.warnings.length || preview.warnings.length ? 'notice' : 'ready';
  return {
    source, format:parsed.format==='mathlive'?'latex':parsed.format, tree, context,
    ...review, kind, preview:preview.text, previewWarnings:preview.warnings,
    promoted:!!group?.promoted,
  };
}

// MathLive может вернуть в value исходную запись, даже если на холсте
// появились другие строки. Сверяем развёрнутую запись фактического поля.
export function matchesVisualMatrices(draft, expanded) {
  if (!draft.matrices?.length) return true;
  function same(a,b) {
    if(a===b || a==null && b==null) return true;
    if(!a || !b || typeof a!=='object' || typeof b!=='object') return false;
    if(Array.isArray(b)) return Array.isArray(a) && a.length===b.length && b.every((v,i)=>same(a[i],v));
    return a.aligned===b.aligned && Object.keys(b).every(key=>same(a[key],b[key]));
  }
  try {
    if(countSlots(expanded)!==countSlots(draft.source)) return false;
    const actual=parseFormula(expanded,'mathlive').tree;
    return same(draft.matrices, inspectTree(actual).matrices);
  } catch {
    return false;
  }
}

// При добавлении третьего столбца внешний разделитель становится отдельной
// парой границ MathLive. Позиции внутри неё смещаются на одну в обе стороны.
export function matrixCursorShift(before, after) {
  if (!before.matrices?.length || before.matrices.length !== after.matrices?.length) return 0;
  for (const [i, old] of before.matrices.entries()) {
    const next = after.matrices[i];
    if (old.left !== '{' || old.right !== '' || old.left !== next.left || old.right !== next.right ||
        old.rows.length !== next.rows.length) continue;
    const start = old.rows[0].length, end = next.rows[0].length;
    if (start === 2 && end === 3) return 1;
    if (start === 3 && end === 2) return -1;
  }
  return 0;
}

export function editableText(draft) {
  if (draft.preview!==undefined) return draft.preview;
  return previewFor(draft.tree,inspectTree(draft.tree),draft.slots).text;
}
