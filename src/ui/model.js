import { isFormat, readWarnings, recordVersion } from '../contracts/input.js';
import { importWarningText } from '../core/records.js';
import { mathLiveDraftSource, parseFormula, serializeFormula } from '../core/index.js';
import { checkString, checkTree } from '../core/tree.js';
import { copyOutcome } from '../core/result.js';
import { copyHints, docsWarnings, wordWarnings } from '../core/result-messages.js';
import { argumentAdvice } from '../clipboard/arguments.js';

// Одна строка может занимать весь лимит ячеек визуального редактора.
export const maxVisualMatrixCells = 256;

export const formats = Object.freeze({
  latex:'LaTeX', unicodemath:'UnicodeMath', mathml:'MathML', omml:'OMML', ascii:'ASCII',
});
export const targets = Object.freeze({ word:'Word', docs:'Google Docs', ...formats });
export const unique = (...groups) => [...new Set(groups.flat().filter(Boolean))];

const dangerousTex = /\\(?:href|url|html\w*|css\w*|class|style|id|include\w*|input|openin|openout|read|write|special|require|usepackage|documentclass|(?:re)?new\w*|provide\w*|(?:e|g|x)?def|let|futurelet|csname|expandafter|catcode|directlua|loop|verb|unicode|tooltip|bbox|enclose)(?![a-zA-Z])/i;
const unsafeMarkup = /<\s*\/?\s*(?:[\w.-]+:)?(?:script|img|mglyph|image|svg|html|iframe|object|embed|style|link|video|audio|canvas)\b/i;
function checkInput(source) {
  checkString(source);
  if (unsafeMarkup.test(source) || dangerousTex.test(source)) {
    throw new Error('Вставьте математическую запись без ссылок, изображений и исполняемых команд.');
  }
}

// A matrix may have intentionally empty cells. A fraction or root inside a cell
// still needs its mandatory arguments. Never infer this from rendered glyphs.
function blank(node) {
  if (!node) return true;
  if (node.type === 'row') return node.children.every(blank);
  if (node.type === 'style') return blank(node.body);
  return (node.type === 'symbol' || node.type === 'text') &&
    !node.value.replace(/[\s\u200B-\u200F\u2060-\u2064\uFEFF]/gu, '');
}

// A trailing binary operator may be deliberate. Look only at the top line
// of a fraction argument, never at a charge in a superscript or a text run.
function fractionHint(part, label) {
  while (part.type === 'style') part = part.body;
  if (part.type !== 'row') return '';
  let sign;
  for (let i=part.children.length-1; i>=0; i--) {
    let node = part.children[i];
    while (node.type === 'style') node = node.body;
    if (blank(node)) continue;
    if (!sign) {
      if (node.type !== 'symbol' || node.kind !== 'operator' || !['+', '−', '-', '=', '×', '÷'].includes(node.value)) return '';
      sign = node.value;
    } else {
      if (node.type === 'symbol' && node.kind === 'operator') return '';
      return 'Проверьте ' + label + '. Он заканчивается знаком «' + sign + '».';
    }
  }
  return '';
}

export function inspectTree(tree, supplied=false) {
  const missing = [];
  const matrices = [];
  let advisory = '';
  const kinds = new Set();
  let cells = 0, count = 0, emptyCell = false, emptyLastLine = false, separateBody = false;
  let fieldSign = false;
  function visit(node, followed=false, fence=null) {
    if (!node) return;
    count++;
    kinds.add(node.type);
    const required = (item, message, fence=null) => {
      if (blank(item)) missing.push(message);
      visit(item, false, fence);
    };
    function requiredBody(message) {
      // Сосед после обязательного, но пустого аргумента, как и прежде,
      // требует подтверждения. Подсказка об остальных узлах его не добавляет.
      if (supplied && followed && blank(node.body)) separateBody=true;
      else required(node.body,message);
    }
    switch (node.type) {
      case 'symbol':
        if (node.kind==='operator' && ['°','″'].includes(node.value)) fieldSign=true;
        break;
      case 'row': {
        const last=node.children.findLastIndex(child=>!blank(child));
        node.children.forEach((child,i)=>visit(child,i<last));
        break;
      }
      case 'fraction':
        advisory ||= fractionHint(node.numerator, 'числитель') || fractionHint(node.denominator, 'знаменатель');
        required(node.numerator, 'Заполните числитель дроби.');
        required(node.denominator, 'Заполните знаменатель дроби.');
        break;
      case 'root':
        required(node.body, 'Введите выражение под корнем.');
        if (node.degree) required(node.degree, 'Укажите степень корня.');
        break;
      case 'script': case 'nary':
        if (node.type === 'script') required(node.base, 'Заполните основание индекса или степени.');
        else if (node.sub || node.sup) requiredBody('Введите выражение после знака оператора.');
        else visit(node.body);
        if (node.sub) required(node.sub, 'Заполните нижний индекс.');
        if (node.sup) required(node.sup, 'Заполните верхний индекс.');
        break;
      case 'matrix':
        if (node.layout === 'matrix') matrices.push({ rows:node.rows, left:fence?.left, right:fence?.right });
        if (node.layout==='equations' && blank(node.rows.at(-1)[0])) emptyLastLine=true;
        for (const [index,line] of node.rows.entries()) for (const item of line) {
          cells++;
          if (node.layout==='equations') required(item, `Заполните строку ${index+1} многострочного выражения.`);
          else {
            if (blank(item)) emptyCell = true;
            visit(item);
          }
        }
        break;
      case 'function':
        visit(node.name);
        if (node.body.type==='fence') required(node.body.body, 'Заполните аргумент функции.',node.body);
        else if (node.name.type==='script') requiredBody('Заполните аргумент функции.');
        else visit(node.body);
        break;
      case 'accent': case 'enclosure':
        required(node.body, 'Заполните выражение под знаком оформления.');
        break;
      case 'fence': visit(node.body, false, node); break;
      case 'style': visit(node.body, false, fence); break;
    }
  }
  visit(tree);
  if (!missing.length && blank(tree)) missing.push('Введите выражение.');
  return { missing, advisory, emptyCell, emptyLastLine, separateBody, fieldSign, kinds, cells, count, matrices };
}

export function emptyDraft(context = null) {
  return {
    source:'', format:'auto', tree:null, ready:false, kind:'empty', error:'', context,
    slots:0, warnings:[], preview:'', previewWarnings:[], selection:null,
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

const countSlots = text => (text.match(/\\placeholder(?:\[[^\]]*\])?\s*\{/g) || []).length;

function matrixRestriction({cells,matrices},slots) {
  if(cells>maxVisualMatrixCells) return `Для визуального ввода доступно до ${maxVisualMatrixCells} ячеек на формулу. Правьте запись в строке ввода.`;
  for(const {rows} of matrices) {
    if(rows.some(line=>line.length!==rows[0].length))
      return 'Выровняйте строки в поле «Быстрый ввод», чтобы на холсте не появились лишние ячейки.';
    if(!slots && rows[0].length===1 && blank(rows.at(-1)[0]))
      return 'Визуальное поле может пропустить последнюю пустую строку матрицы. Правьте запись в строке ввода.';
  }
  return '';
}

function previewFor(tree, inspection, slots) {
  const restriction=matrixRestriction(inspection,slots);
  if (restriction) return {text:null,warnings:[restriction]};
  if (inspection.count > 2400) return {
    text:null, warnings:['Крупная формула доступна в строке ввода и в описании структуры.'],
  };
  try {
    const view = serializeFormula(tree, 'mathlive');
    if (view.text.length > 12000 || dangerousTex.test(view.text)) throw Error();
    if (slots) view.text = restoreSlots(tree, view.text);
    return view;
  } catch {
    return {text:null, warnings:['Для этой записи визуальный ввод недоступен. Используйте строку ввода.']};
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
  checkString(source);
  if (format!=='auto' && format!=='mathlive' && !isFormat(format)) throw Error('Выберите формат ввода.');
  if (context !== null && typeof context !== 'string') throw Error('Неверная привязка формулы.');
  if (provided !== undefined && !provided) throw Error('Проверьте дерево формулы.');
  if (!source.trim() && !provided) return {...emptyDraft(context),source,format};
  if (!provided) checkInput(source);
  const extra = [];
  if (provided) checkTree(provided, w => extra.push(w));
  const parsed = provided
    ? { tree:structuredClone(provided), source, format, warnings:extra }
    : parseFormula(source, format);
  const slots = !provided && ['latex','mathlive'].includes(parsed.format) ? countSlots(source) : 0;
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
  const detached = provided && argumentAdvice(tree, true)?.advisory;
  const provenance = unique(warnings,parsed.warnings,extra,
    inspection.separateBody && (detached || 'Аргумент записан отдельно от оператора. Проверьте границы выражения после переноса.'));
  const notices = unique(provenance,
    inspection.emptyCell && !slots && 'В матрице есть пустые ячейки.');
  const incomplete = inspection.missing.length > slots;
  const kind = incomplete ? 'incomplete' : slots ? 'slots' :
    notices.length || preview.warnings.length ? 'notice' : 'ready';
  return {
    source, format:parsed.format==='mathlive'?'latex':parsed.format, tree, context,
    ready:kind==='ready' || kind==='notice', kind,
    error:incomplete ? unique(inspection.missing).join(' ') : slots?'Заполните пустые поля формулы.':'',
    slots:Math.max(slots, inspection.missing.length), matrices:inspection.matrices,
    // A typing hint is local to this tree. It is not a conversion loss.
    advisory:unique(inspection.advisory, !inspection.separateBody && detached).join('\n'),
    detachedAdvice:!!detached,
    warnings:notices, provenance, preview:preview.text, previewWarnings:preview.warnings, kinds:inspection.kinds,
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
    return Object.keys(b).every(key=>same(a[key],b[key]));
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

export function project(draft, viewFormat) {
  if (viewFormat === 'auto' || draft.format === viewFormat || !draft.tree) {
    return {text:draft.source, warnings:[], derived:false};
  }
  const output = serializeFormula(draft.tree,viewFormat);
  return {...output, derived:true};
}

export function exportDraft(draft, format) {
  if (!draft.ready) throw Error(draft.error || 'Сначала введите формулу.');
  const {text, warnings} = serializeFormula(draft.tree,format);
  return {
    text, tree:structuredClone(draft.tree), source:draft.source, format:draft.format,
    warnings:unique(draft.warnings,warnings),
  };
}

// Word treats block MathML as a separate paragraph. Change only the root
// attribute in generated XML. The ordinary MathML target remains unchanged.
function copyText(text,target) {
  if(target==='word') return text.replace(/^<math([^<>]*) display="block">/,'<math$1 display="inline">');
  return text;
}

// Один путь для любого обработчика. В диалог попадают только известные
// предупреждения маршрута и те, которые воспроизводит местный сериализатор.
const routeMessages = {
  docs:new Set(Object.values(docsWarnings)), word:new Set(Object.values(wordWarnings)),
};
const reviewCopy = 'Обработчик копирования сообщил о возможных потерях. Сверьте запись с исходником.';

function providerRecord(provider, tree, target) {
  try {
    const record = provider(structuredClone(tree),target);
    if (record==null) return null;
    const version = recordVersion(record);
    const {text, format, hint, target:destination} = record;
    if (version === 1 && !isFormat(format)) throw Error();
    checkString(text);
    if (!text.trim()) throw Error();
    const warnings = readWarnings(record.warnings,version).map(warning => warning.message);
    if (version === 1) {
      // Проверяем запись обработчика в заявленном формате, даже если
      // исходный черновик готов и обработчик не сообщил о потерях.
      const checked = makeDraft(text,format);
      if (!checked.ready) throw Error();
      warnings.push(...checked.warnings);
    }
    return {text,format,target:destination,warnings,hint};
  } catch {
    throw Error('Проверьте результат подготовки формулы для копирования.');
  }
}

export function prepareCopy(draft, target, provider) {
  if (!draft.ready) throw Error(draft.error || 'Сначала введите формулу.');
  if (typeof target!=='string' || !Object.hasOwn(targets,target)) throw Error('Выберите цель копирования.');
  const outcome = copyOutcome(target);
  const {format} = outcome;
  const supplied = provider && providerRecord(provider,draft.tree,target);
  if (supplied != null) {
    if (typeof supplied.text !== 'string' || !supplied.text || supplied.target !== target ||
        (supplied.format!==undefined && supplied.format!==format) ||
        !Array.isArray(supplied.warnings) || supplied.warnings.some(w=>typeof w!=='string')) {
      throw Error('Проверьте результат подготовки формулы для копирования.');
    }
    let local;
    const checked = supplied.warnings.map(message=>{
      if (routeMessages[target]?.has(message) || draft.warnings.includes(message)) return message;
      local ??= serializeFormula(draft.tree,format).warnings;
      return local.includes(message) ? message : reviewCopy;
    });
    const advice = target==='docs' && argumentAdvice(draft.tree);
    const hint = supplied.hint===copyHints[target] ? copyHints[target] : 'Проверьте вставку.';
    return {target,format,outcome,text:copyText(supplied.text,target),warnings:unique(draft.warnings,checked),
      ...(advice || (supplied.hint ? {hint} : null))};
  }
  const {text,warnings} = serializeFormula(draft.tree,format);
  const {kinds} = draft;
  if (target === 'docs' && ['matrix','style','accent','enclosure'].some(k=>kinds.has(k))) {
    warnings.push('Google Docs может оставить запись текстом или изменить оформление. Проверьте результат после вставки.');
  }
  if (target === 'word' && ['accent','style','enclosure'].some(k=>kinds.has(k))) {
    warnings.push('Проверьте оформление и расположение знаков после вставки в Word.');
  }
  if (target==='docs' && /[\r\n\u0085\u2028\u2029]/.test(text)) {
    throw Error('Для Google Docs нужна однострочная запись. Выберите другой формат.');
  }
  return {format,target,outcome,text:target==='docs'?'\\('+text+'\\)':copyText(text,target),warnings:unique(draft.warnings,warnings),
    ...(target==='docs' ? argumentAdvice(draft.tree) : null)};
}
