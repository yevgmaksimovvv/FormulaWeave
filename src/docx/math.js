import { inspectTree } from '../core/inspection.js';
import { check, limits } from './archive.js';
import { hidesText, standaloneVisibility } from './visibility.js';
import { attr, isMath, isWord, M, MS, on, parseXml, serialize, W, WS, walk } from './xml.js';

const shapes = new Map(Object.entries({
  f: 'fraction', rad: 'root', sSub: 'script', sSup: 'script', sSubSup: 'script', sPre: 'script',
  nary: 'nary', func: 'function', limLow: 'limit', limUpp: 'limit', d: 'fence',
  m: 'matrix', eqArr: 'equations', bar: 'accent', acc: 'accent', groupChr: 'accent',
  box: 'enclosure', borderBox: 'enclosure', phant: 'phantom',
}));
const argumentsByTag = new Map(Object.entries({
  num: 'numerator', den: 'denominator', deg: 'degree', sub: 'subscript', sup: 'superscript',
  fName: 'functionName', lim: 'limit', e: 'body',
}));
const bodyRoles = new Map(Object.entries({
  sSub: 'base', sSup: 'base', sSubSup: 'base', sPre: 'base', rad: 'radicand', func: 'argument',
  limLow: 'base', limUpp: 'base', mr: 'cell', eqArr: 'line', d: 'inside',
}));
function roleOf(el) {
  const parent = el.parentNode.localName;
  if (el.localName === 'e') return bodyRoles.get(parent) ?? 'body';
  if (el.localName === 'lim') return parent === 'limLow' ? 'lowerLimit' : 'upperLimit';
  if (parent === 'nary' && el.localName === 'sub') return 'lowerLimit';
  if (parent === 'nary' && el.localName === 'sup') return 'upperLimit';
  return argumentsByTag.get(el.localName);
}

const allowedArgs = new Map(Object.entries({
  f: /^num den$/, rad: /^(?:deg )?e$/, sSub: /^e sub$/, sSup: /^e sup$/, sSubSup: /^e sub sup$/,
  sPre: /^sub sup e$/, nary: /^(?:sub )?(?:sup )?e$/, func: /^fName e$/, limLow: /^e lim$/,
  limUpp: /^e lim$/, d: /^e(?: e)*$/, m: /^mr(?: mr)*$/, eqArr: /^e(?: e)*$/, mr: /^e(?: e)*$/,
  bar: /^e$/, acc: /^e$/, groupChr: /^e$/, box: /^e$/, borderBox: /^e$/, phant: /^e$/,
}));
const props = new Set(('argPr argSz ctrlPr rPr sty scr nor lit aln brk type degHide subHide supHide ' +
  'chr begChr endChr sepChr grow limLoc shp pos vertJc baseJc plcHide mcs mc mcPr count mcJc ' +
  'rSp rSpRule cSp cGp cGpRule maxDist objDist diff noBreak opEmu show transp zeroAsc zeroDesc zeroWid ' +
  'hideBot hideTop hideLeft hideRight strikeBLTR strikeH strikeTLBR strikeV').split(' '));
for (const key of shapes.keys()) props.add(key + 'Pr');
const wordProps = new Set(('rPr rFonts b bCs i iCs color sz szCs lang noProof kern spacing u highlight shd ' +
  'rStyle vertAlign strike dstrike caps smallCaps position vanish webHidden specVanish').split(' '));

export const isProperty = node => (isMath(node) && props.has(node.localName)) || isWord(node, 'rPr');

function validChildren(el) {
  const name = el.localName;
  const children = Array.from(el.children);
  const order = allowedArgs.get(name);
  if (order) {
    if (isMath(children[0], name + 'Pr')) children.shift();
    return children.every(c => isMath(c)) && order.test(children.map(c => c.localName).join(' '));
  }
  if (name === 't') return !children.length && Array.from(el.childNodes).every(node => node.nodeType === 3);
  if (name === 'r') {
    if (isMath(children[0], 'rPr')) children.shift();
    if (isWord(children[0], 'rPr')) children.shift();
    return children.length && children.every(c => isMath(c, 't'));
  }
  if (name === 'oMath' || argumentsByTag.has(name)) {
    // У аргумента свойства допустимы только на границах. Свойство между
    // двумя частями текста делает структуру неоднозначной для записи.
    if (name !== 'oMath' && isMath(children[0], 'argPr')) children.shift();
    if (name !== 'oMath' && isMath(children.at(-1), 'ctrlPr')) children.pop();
    return children.every(c => isMath(c) && (shapes.has(c.localName) || c.localName === 'r'));
  }
  return props.has(name) && children.every(isProperty);
}

const invalidMath = 'Неизвестная или повреждённая структура OfficeMath.';
const hidden = 'В формуле есть скрытые фрагменты.';
const nonMath = 'Обычный текст внутри формулы.';

export function analyze(doc, root, visibility = standaloneVisibility) {
  const span = doc.span(root);
  check(isMath(root, 'oMath'), 'Нужна одна формула OfficeMath.');
  check(span.end - span.start <= limits.formula, 'Одна из формул больше 128 КиБ.');
  const units = [];
  const runs = [];
  const kinds = new Set();
  let reason = '';
  let formatWarning = false;
  function visit(el, roles, containers, run) {
    const name = el.localName;
    if (el !== root && isMath(el, 'oMath')) reason ||= invalidMath;
    for (const a of el.attributes) {
      if (a.name === 'xmlns' || a.prefix === 'xmlns' || a.prefix === 'xml') continue;
      if (!isMath(a) && !isWord(a)) reason ||= invalidMath;
    }
    if (!isMath(el, 't') && Array.from(el.childNodes).some(n => n.nodeType === 3 && n.data.trim()))
      reason ||= invalidMath;
    if (isWord(el)) {
      if (!wordProps.has(name)) reason ||= invalidMath;
      if (hidesText(el)) reason ||= hidden;
      if (name === 'rStyle' && (!isWord(el.parentNode, 'rPr') ||
        !(isMath(el.parentNode.parentNode, 'r') || isMath(el.parentNode.parentNode, 'ctrlPr')))) reason ||= invalidMath;
      formatWarning = true;
    } else if (!isMath(el) || el.namespaceURI !== root.namespaceURI || !validChildren(el)) {
      reason ||= invalidMath;
    }
    const arg = isMath(el) && roleOf(el);
    const kind = isMath(el) && shapes.get(name);
    if (kind) {
      containers = [...containers, kind];
      kinds.add(kind);
    }
    const shape = containers.at(-1) ?? null;
    if (arg) roles = [...roles, arg];
    const role = roles.at(-1) ?? 'formula';
    if (arg || kind || el === root) {
      units.push({ node: el, role, roles, shape, containers, type: arg ? 'argument' : kind ? 'shape' : 'formula' });
    }
    if (isMath(el, 'r')) {
      reason ||= visibility(el, 'character');
      run = { node: el, role, roles, shape, containers, type: 'run', text: '', leaves: [], reason: '' };
      units.push(run);
      runs.push(run);
    }
    if (isMath(el, 'ctrlPr') && el.children.length) reason ||= visibility(el, 'character');
    if (isMath(el, 't')) {
      if (!run || !isMath(el.parentNode, 'r') || el.textContent.length > 32_768) reason ||= invalidMath;
      else {
        run.text += el.textContent;
        run.leaves.push(el);
      }
    }
    if (run && (name === 'nor' || name === 'lit') && on(el)) run.reason = nonMath;
    if (isMath(el, 'phant')) reason ||= hidden;
    if (['degHide', 'subHide', 'supHide'].includes(name) && on(el)) {
      const wrapped = el.parentNode.parentNode;
      const child = Array.from(wrapped.children).find(c => isMath(c, name.slice(0, -4)));
      if (child?.textContent.trim()) reason ||= hidden;
    }
    if (isMath(el, 'rPr') || isMath(el, 'ctrlPr')) formatWarning = true;
    for (const child of el.children) visit(child, roles, containers, run);
  }
  visit(root, [], [], null);
  const omml = serialize(root);
  check(omml.length <= 2 * limits.formula, 'Разметка формулы слишком велика для просмотра.');
  return { root, omml, runs, units, text: runs.map(run => run.text).join(''), shapes: [...kinds], reason, formatWarning };
}

export function asOmml(unit) {
  if (unit.type === 'formula') return serialize(unit.node);
  const content = unit.type === 'argument' ? expressionChildren(unit.node) : [unit.node];
  return `<m:oMath xmlns:m="${unit.node.namespaceURI}">${content.map(serialize).join('')}</m:oMath>`;
}

function expressionChildren(node) {
  return Array.from(node.children).filter(child => !isMath(child, 'argPr') && !isMath(child, 'ctrlPr'));
}

// Разбиение текста на несколько m:r допустимо. Перенос через границу
// аргумента, исчезновение контейнера и смена числа ячеек — уже потеря.
function topology(node) {
  const parts = [];
  for (const child of node.children) {
    if (!isMath(child) || props.has(child.localName)) continue;
    if (isMath(child, 'r')) {
      if (parts.at(-1) !== 'r') parts.push('r');
      continue;
    }
    // В экспортированных документах пустой скрытый показатель бывает опущен.
    if (isMath(child, 'deg') && !child.children.length && isMath(node, 'rad')) continue;
    parts.push(topology(child));
  }
  return node.localName + '(' + parts.join(',') + ')';
}

function preserved(source, root) {
  return isMath(root, 'oMath') && topology(source) === topology(root);
}

// Проверяем именно исходное выделение до передачи в редактор. При ручном
// наборе новая формула может уже не содержать опущенную конструкцию.
export function structuralRestriction(unit, range, core) {
  if (!range) return 'Нет отдельного участка для структурной замены.';
  if (!core?.parseFormula || !core?.serializeFormula) return 'Для структурной замены нужен редактор формул.';
  const loss = (unit.type === 'formula' ? 'Замена всей формулы' : 'Замена фрагмента') +
    ' отключена. Возможна потеря структуры.';
  try {
    const source = asOmml(unit);
    const input = core.parseFormula(source, 'omml');
    if (input.warnings.length) return loss;
    const output = core.serializeFormula(input.tree, 'omml');
    return !output.warnings.length && preserved(parseXml(source).root, parseXml(output.text).root) ? '' : loss;
  } catch {
    return loss;
  }
}

// The source XML is never used as replacement markup. Require an unambiguous,
// warning-free conversion through the trusted local formula module.
export function replacementContent(source, core, namespace) {
  check(core?.parseFormula && core?.serializeFormula, 'Для структурной замены нужен редактор формул.');
  check(typeof source === 'string' && source.length <= limits.formula, 'Слишком большая формула замены.');
  const parsed = parseXml(source);
  const candidate = analyze(parsed, parsed.root);
  check(!candidate.reason && candidate.text.trim(), candidate.reason || 'Формула замены пуста.');
  const { tree, warnings } = core.parseFormula(source, 'omml');
  const { missing } = inspectTree(tree, true);
  check(!missing.length, missing[0]);
  const output = core.serializeFormula(tree, 'omml');
  const safe = parseXml(output.text);
  check(!warnings.length && !output.warnings.length && preserved(parsed.root, safe.root),
    'Возможна потеря структуры при преобразовании формулы замены.');
  const result = analyze(safe, safe.root);
  check(!result.reason && result.text.trim() && safe.root.namespaceURI === M, 'Не удалось проверить формулу замены.');
  const fragments = expressionChildren(safe.root);
  if (namespace === M) return fragments.map(serialize).join('');
  check(namespace === MS, 'Неизвестное пространство имён OfficeMath.');
  // Only rewrite declarations, never text or attribute values in a formula.
  return fragments.map(node => {
    const standalone = parseXml(serialize(node));
    const edits = [];
    for (const el of walk(standalone.root)) {
      const { start, openEnd } = standalone.span(el);
      const tag = standalone.text.slice(start, openEnd);
      for (const match of tag.matchAll(/\sxmlns(?::[^\s=]+)?="([^"]*)"/g)) {
        const to = match[1] === M ? MS : match[1] === W ? WS : null;
        if (to) edits.push([start + match.index, match[0], match[0].replace(match[1], to)]);
      }
    }
    let text = standalone.text;
    for (const [at, from, to] of edits.reverse()) text = text.slice(0, at) + to + text.slice(at + from.length);
    return text;
  }).join('');
}

export function fragmentRange(doc, unit) {
  const nodes = unit.type === 'argument' || unit.type === 'formula' ? expressionChildren(unit.node) : [unit.node];
  if (!nodes.length) return null;
  for (let i = 1; i < nodes.length; i++) {
    let node = nodes[i - 1].nextSibling;
    while (node && node.nodeType !== 1) node = node.nextSibling;
    if (node !== nodes[i]) return null;
  }
  const start = doc.span(nodes[0]).start;
  const end = doc.span(nodes.at(-1)).end;
  if (/<!--|<\?/.test(doc.text.slice(start, end))) return null;
  return { start, end };
}
