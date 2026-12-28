import {isEquation} from './equation.js';
import {readInput, reviewInput, unique} from '../core/model.js';
import {inspectTree} from '../core/inspection.js';
import {previewRecord} from '../core/preview.js';
import {serializeFormula} from '../core/index.js';
import {fileOutcome, mathOutcome} from '../core/result.js';
import {checkString, limits} from '../core/tree.js';
import {readXML, office, strictOffice, word, strictWord, mathML} from '../core/xml.js';
import {signs, functions, styles, marks, spaces, environments, delimiters} from '../core/notation.js';

export const types = Object.freeze({
  latex:{name:'LaTeX', suffix:'.tex', hint:'Фрагмент одной формулы без преамбулы документа.'},
  mathml:{name:'MathML', suffix:'.mml', hint:'Presentation MathML для редакторов формул, включая LibreOffice Math.'},
  omml:{name:'OfficeMath', suffix:'.xml', hint:'Одна формула OMML. Для документа Word используйте раздел «Документ».'},
  unicodemath:{name:'UnicodeMath', suffix:'.txt', hint:'Линейная запись с математическими знаками Unicode.'},
  ascii:{name:'ASCII', suffix:'.txt', hint:'Клавиатурная запись формулы обычным текстом.'},
});
export const extensions = ['.tex', '.mml', '.xml', '.txt'];
export const maxBytes = limits.source * 3 + 3; // Three UTF-8 bytes per UTF-16 unit, plus an optional BOM.
const sizeError = 'Формула слишком длинная. Предел — 131 072 знака UTF-16.';
const encodingError = 'Не удалось прочитать текст. Выберите файл в кодировке UTF-8.';
const markupError = 'Выберите одну формулу без ссылок, изображений и исполняемых команд.';
const formatError = 'Расширение файла не соответствует содержимому. Проверьте формат формулы.';
const commands = new Set([
  ...signs.keys(), ...functions, ...styles.keys(), ...marks.keys(), ...spaces.keys(),
  ...environments.keys(), ...delimiters.keys(),
  ...('sqrt root frac dfrac tfrac cfrac binom dbinom tbinom bmod genfrac begin end substack eqarray ' +
    'left right mleft mright middle abs norm text textrm mbox operatorname color textcolor ' +
    'overset stackrel underset boxed cancel phantom placeholder backslash displaystyle textstyle ' +
    'scriptstyle scriptscriptstyle limits nolimits of textbackslash textasciicircum textasciitilde').split(' '),
]);

export const isFileCommand = name => commands.has(name);

function checkLinear(text, latex) {
  // A pair of inequalities (a<b>c) is not a tag. Reject document markup,
  // attributes and complete XML fragments even in a file renamed to .txt.
  text = text.trim();
  if (/<[?!/]/.test(text)) throw Error(formatError);
  for (const match of text.matchAll(/<[\p{L}_][^<>]*>/gu)) {
    if (!match.index || /[=/]/.test(match[0])) throw Error(formatError);
  }
  const pairs = new Map([['$', '$'], ['$$', '$$'], ['\\(', '\\)'], ['\\[', '\\]']]);
  let closing, quoted = false;
  for (const match of text.matchAll(/\\([a-zA-Z]+|.)|\$\$?|"/gsu)) {
    const name = match[1];
    if (match[0] === '"') {
      if (!latex) quoted = !quoted;
      continue;
    }
    if (!name && quoted) continue; // e.g. a price in a keyboard text run
    if (!name || '()[]'.includes(name)) {
      if (latex && !match.index && pairs.has(match[0])) closing = pairs.get(match[0]);
      else if (closing === match[0] && match.index + closing.length === text.length) closing = null;
      else throw Error('Выберите один фрагмент формулы без текста документа.');
      continue;
    }
    if (/^[A-Za-z]/.test(name) && !commands.has(name)) throw Error(markupError);
    if (name === 'begin' || name === 'end') {
      const group = text.slice(match.index+match[0].length).match(/^\s*\{([^{}]*)\}/)?.[1];
      if (!latex || !environments.has(group?.trim())) throw Error('Нужен фрагмент формулы без документа LaTeX и макросов.');
    }
  }
}

function inspectXML(text, extension) {
  const declaration = text.trimStart().match(/^<\?xml\s+[^?]*\?>/i)?.[0];
  const encoding = declaration?.match(/\bencoding\s*=\s*['"]([^'"]+)['"]/i)?.[1];
  if (encoding && !/^utf-8$/i.test(encoding)) throw Error(encodingError);
  const root = readXML(text);
  const ns = root.namespaceURI;
  const presentation = root.localName === 'math' && (!ns || ns === mathML);
  const equation = ['oMath','oMathPara'].includes(root.localName) && [office,strictOffice].includes(ns);
  if (!presentation && !equation || extension === '.mml' && !presentation) throw Error(formatError);

  // The XML reader rejects entities, processing instructions and DTD before
  // constructing the inert DOM. Inspect even metadata ignored by converters.
  let count = 0;
  function visit(node) {
    if (node.namespaceURI !== ns && (presentation || node.namespaceURI !== (ns === office ? word : strictWord))) {
      throw Error(markupError);
    }
    const name = node.localName;
    if (presentation && name === 'math' || equation && name === 'oMath') count++;
    if (/^(?:annotation-xml|mglyph|maction|object|drawing|hyperlink|pict|instrText|fldSimple|altChunk|script|iframe|style|link|embed|image)$/i.test(name)) {
      throw Error(markupError);
    }
    for (const attr of Array.from(node.attributes)) {
      if (attr.namespaceURI === 'http://www.w3.org/2000/xmlns/') continue;
      if (attr.namespaceURI && ![ns,word,strictWord,'http://www.w3.org/XML/1998/namespace'].includes(attr.namespaceURI) ||
          /^(?:on.*|href|src|srcset|altimg|style|action|target|base|definitionURL|schemaLocation|link|embed)$/i.test(attr.localName) ||
          /(?:url\s*\(|(?:https?|file|javascript|data):)/i.test(attr.value)) throw Error(markupError);
    }
    let first = true;
    for (let child=node.firstChild; child; child=child.nextSibling) {
      if (child.nodeType !== 1) continue;
      if (presentation && (name === 'annotation' || name === 'semantics' && !first && child.localName !== 'annotation')) {
        throw Error('В semantics после формулы допустимы только текстовые аннотации.');
      }
      visit(child);
      first = false;
    }
  }
  visit(root);
  if (count !== 1) throw Error('В файле должна быть одна формула.');
  return presentation ? 'mathml' : 'omml';
}

export async function readLocalFile(file, preserve = false) {
  const extension = file?.name?.match(/\.[a-z]+$/i)?.[0].toLowerCase();
  if (!extensions.includes(extension)) throw Error('Выберите файл .tex, .mml, .xml или .txt.');
  if (!Number.isSafeInteger(file.size) || file.size < 1) throw Error('Файл пуст. Выберите файл с формулой.');
  if (file.size > maxBytes) throw Error(sizeError);
  let bytes;
  try { bytes = await file.arrayBuffer(); }
  catch { throw Error('Файл недоступен. Проверьте разрешение на чтение и выберите его заново.'); }
  if (bytes.byteLength !== file.size) throw Error('Размер файла изменился. Выберите файл заново.');
  let text;
  try { text = new TextDecoder('utf-8', {fatal:true}).decode(bytes); }
  catch { throw Error(encodingError); }
  if (text.includes('\0')) throw Error(encodingError);
  checkString(text);
  if (!text.trim()) throw Error('Файл пуст. Выберите файл с формулой.');
  if (extension === '.tex' && (preserve || isEquation(text))) return {text, extension, bytes:new Uint8Array(bytes)};
  return {text, extension};
}

export function previewFile({text,extension}, choice) {
  checkString(text);
  let format;
  if (extension === '.mml' || extension === '.xml') {
    format = inspectXML(text, extension);
  } else {
    if (extension === '.tex') format = 'latex';
    else if (extension === '.txt') {
      format = choice ?? (/[^\x00-\x7F]/u.test(text) ? 'unicodemath' : 'ascii');
      if (!['ascii','unicodemath'].includes(format)) throw Error(formatError);
    } else throw Error(formatError);
    checkLinear(text, format === 'latex');
  }
  const input = readInput(text, format);
  if (!input) throw Error('Заполните все обязательные части формулы.');
  const inspection = inspectTree(input.tree);
  const draft = reviewInput(input, inspection);
  if (!draft.ready) throw Error(draft.error || 'Заполните все обязательные части формулы.');
  if (draft.warnings.some(w => w.startsWith('Неизвестная команда'))) throw Error(markupError);
  if (draft.warnings.some(w => /^Элемент (MathML|OMML) .*не поддерживается/.test(w))) {
    throw Error('В файле есть неподдерживаемая разметка формулы.');
  }
  const preview = previewRecord(input.tree, inspection, input.slots);
  return {format, text, tree:input.tree, warnings:unique(draft.warnings, preview.warnings, draft.advisory)};
}

export function previewExport(draft, format) {
  if (!draft.ready) throw Error(draft.error || 'Сначала введите формулу.');
  if (!Object.hasOwn(types,format)) throw Error(formatError);
  const {text, warnings} = serializeFormula(draft.tree, format);
  // Validate the generated record in the same dialect that would open it.
  // Never send the original source to a file as a fallback for a failed export.
  const notices = unique(draft.warnings, draft.previewWarnings, warnings);
  let verified;
  try {
    verified = previewFile({text,extension:types[format].suffix}, format);
    if (verified.format !== format) throw Error(formatError);
  } catch (error) {
    const reason = error.message === markupError ? 'Запись содержит неподдерживаемую команду или разметку.' : error.message;
    throw Error(unique('Не удалось проверить запись ' + types[format].name + '. Выберите другой формат.',reason,notices).join(' '));
  }
  return {...verified, outcome:fileOutcome(format), warnings:unique(notices, verified.warnings),
    ...(format===mathOutcome.format ? {importOutcome:mathOutcome} : {})};
}
