import { parseFormula, serializeFormula } from '../core/index.js';
import { checkString, checkTree } from '../core/tree.js';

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

export function inspectTree(tree) {
  const missing = [];
  const kinds = new Set();
  let cells = 0, count = 0, emptyCell = false;
  function visit(node) {
    if (!node) return;
    count++;
    kinds.add(node.type);
    const required = (item, message) => {
      if (blank(item)) missing.push(message);
      visit(item);
    };
    switch (node.type) {
      case 'row': node.children.forEach(visit); break;
      case 'fraction':
        required(node.numerator, 'Заполните числитель дроби.');
        required(node.denominator, 'Заполните знаменатель дроби.');
        break;
      case 'root':
        required(node.body, 'Введите выражение под корнем.');
        if (node.degree) required(node.degree, 'Укажите степень корня.');
        break;
      case 'script': case 'nary':
        if (node.type === 'script') required(node.base, 'Заполните основание индекса или степени.');
        else visit(node.body);
        if (node.sub) required(node.sub, 'Заполните нижний индекс.');
        if (node.sup) required(node.sup, 'Заполните верхний индекс.');
        break;
      case 'matrix':
        for (const line of node.rows) for (const item of line) {
          cells++;
          if (blank(item)) emptyCell = true;
          visit(item);
        }
        break;
      case 'function':
        visit(node.name);
        visit(node.body);
        break;
      case 'accent': case 'enclosure':
        required(node.body, 'Заполните выражение под знаком оформления.');
        break;
      case 'fence': case 'style': visit(node.body); break;
    }
  }
  visit(tree);
  if (!missing.length && blank(tree)) missing.push('Введите выражение.');
  return { missing, emptyCell, kinds, cells, count };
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

function previewFor(tree, inspection, slots) {
  if (inspection.cells > 256 || inspection.count > 2400) return {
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

export function makeDraft(source, format = 'auto', options = {}, visual = false) {
  const { context = null, warnings = [], tree:provided } = options;
  checkString(source);
  if (!provided && format!=='auto' && format!=='mathlive' && !Object.hasOwn(formats,format)) throw Error('Выберите формат ввода.');
  if (context !== null && typeof context !== 'string') throw Error('Неверная привязка формулы.');
  if (!Array.isArray(warnings) || warnings.some(w => typeof w !== 'string')) throw Error('Проверьте предупреждения при импорте.');
  if (!source.trim() && !provided) return {...emptyDraft(context),source,format};
  if (!provided) checkInput(source);
  const extra = [];
  if (provided) checkTree(provided, w => extra.push(w));
  const parsed = provided
    ? { tree:structuredClone(provided), source, format, warnings:extra }
    : parseFormula(source, format);
  const tree = parsed.tree;
  const inspection = inspectTree(tree);
  const slots = !provided && ['latex','mathlive'].includes(parsed.format)
    ? (source.match(/\\placeholder(?:\[[^\]]*\])?\s*\{/g) || []).length : 0;
  // Direct typing is already displayed. Delay the extra serialization and
  // round trip until this history entry really needs to be restored.
  const preview = visual ? {text:undefined,warnings:[]} : previewFor(tree,inspection,slots);
  const notices = unique(warnings, parsed.warnings,
    inspection.emptyCell && !slots && 'В матрице есть пустые ячейки.');
  const incomplete = inspection.missing.length > slots;
  const kind = incomplete ? 'incomplete' : slots ? 'slots' :
    notices.length || preview.warnings.length ? 'notice' : 'ready';
  return {
    source, format:parsed.format==='mathlive'?'latex':parsed.format, tree, context,
    ready:kind==='ready' || kind==='notice', kind,
    error:incomplete ? unique(inspection.missing).join(' ') : slots?'Заполните пустые поля формулы.':'',
    slots:Math.max(slots, inspection.missing.length),
    warnings:notices, preview:preview.text, previewWarnings:preview.warnings, kinds:inspection.kinds,
  };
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

export function prepareCopy(draft, target, provider) {
  if (!draft.ready) throw Error(draft.error || 'Сначала введите формулу.');
  if (!Object.hasOwn(targets,target)) throw Error('Выберите цель копирования.');
  const supplied = provider?.(structuredClone(draft.tree),target);
  if (supplied != null) {
    if (typeof supplied.text !== 'string' || !supplied.text || supplied.target !== target ||
        !Array.isArray(supplied.warnings) || supplied.warnings.some(w=>typeof w!=='string')) {
      throw Error('Проверьте результат подготовки формулы для копирования.');
    }
    return {...supplied, text:copyText(supplied.text,target), warnings:unique(draft.warnings,supplied.warnings)};
  }
  const format = target === 'word' ? 'mathml' : target === 'docs' ? 'latex' : target;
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
  return {format,target,text:target==='docs'?'\\('+text+'\\)':copyText(text,target),warnings:unique(draft.warnings,warnings)};
}
