import { check, limits } from './archive.js';
import { analyze } from './math.js';
import { branchForSearch, pathRestriction, revisionRestriction, textboxes } from './containers.js';
import { rowRestriction } from './visibility.js';
import { ambiguous, attr, isAlternative, isMath, isWord, walk, wordChild, wordProperties } from './xml.js';

const labels = {
  main: 'Основной текст', header: 'Верхний колонтитул', footer: 'Нижний колонтитул',
  footnote: 'Сноски', endnote: 'Концевые сноски', comment: 'Примечания', standalone: 'Формула',
};
const separate = {
  field: 'Поле Word. Содержимое пересчитывается в Word.',
  picture: 'Рисунок. Редактируемой структуры OfficeMath нет.',
  ole: 'Встроенный объект OLE. Содержимое не открывалось.',
};
const changed = 'Область с исправлениями или ограничением правки.';
const inField = 'Формула находится в поле Word.';
const compact = text => text.replace(/\s+/gu, ' ').trim();

function localRestriction(el) {
  if (!isWord(el) && !isMath(el)) return 'Формула находится в неизвестной разметке.';
  if (isWord(el)) {
    if (['ins', 'del', 'moveFrom', 'moveTo', 'customXml', 'smartTag'].includes(el.localName)) return changed;
    if (isWord(el, 'sdt')) {
      const props = wordProperties(el, 'sdtPr');
      const locks = wordProperties(props[0], 'lock');
      const contents = wordProperties(el, 'sdtContent');
      if (ambiguous(el, props) || ambiguous(props[0], locks) || contents.length !== 1 || ambiguous(el, contents))
        return 'Неоднозначные свойства элемента управления Word.';
      const bound = props.length && Array.from(walk(props[0])).some(node => node.localName === 'dataBinding' &&
        (isWord(node) || node.namespaceURI === 'http://schemas.microsoft.com/office/word/2012/wordml'));
      if ((locks.length && attr(locks[0]) !== 'unlocked') || bound)
        return 'Элемент управления заблокирован или связан с данными.';
    }
  }
  return '';
}

function closeParagraph(p, previous) {
  const formulas = p.entries.filter(record => record.math);
  const numbers = [];
  for (const { item } of p.entries) {
    if (item.kind !== 'field') continue;
    if (item.field === 'SEQ' && item.value) numbers.push(item.value);
  }
  if (!numbers.length && formulas.length === 1) {
    const printed = /\(([0-9]+(?:[.-][0-9]+)*)\)\s*$/.exec(p.text);
    if (printed) numbers.push(printed[1]);
  }
  if (numbers.length === formulas.length) formulas.forEach(({ item }, i) => { item.number = numbers[i]; });
  for (const { item, offset } of p.entries) {
    const excerpt = compact(p.text.slice(Math.max(0, offset - 85), offset + 110));
    item.context = previous && !p.prose && item.kind === 'formula' ? previous : excerpt;
  }
  return p.prose && !formulas.length ? compact(p.text).slice(-100) : previous;
}

function readStory(model, part, index, state) {
  const { story, doc } = model.sources.get(part);
  let paragraph = 0;
  let previous = '';
  let table = 0;
  let section;
  let newSection = true;
  const fields = [];
  const ranges = new Set();

  // Coordinates exist only during this story scan. Equal positions mean
  // adjacent content, regardless of run boundaries or formatting.
  const starts = new Map(), ends = new Map(), ids = new Set(), names = new Map();
  const candidates = [];
  let pos = 0, overflow = false, marks = 0, prior;
  let chapter1 = 0, chapter2 = 0, h1 = 0, h2 = 0;

  function observe(el, ctx) {
    if (story !== 'main') return;
    const p = ctx.p;
    if (p && (ctx.reason || ranges.size || isAlternative(el))) p.unsafe = p.headingUnsafe = true;
    if (p && isWord(el) && ['tab','footnoteReference','endnoteReference','commentReference',
      'commentRangeStart','commentRangeEnd','lastRenderedPageBreak','ptab','separator','annotationRef',
      'softHyphen','noBreakHyphen','drawing','pict','object'].includes(el.localName)) p.unsafe = true;
    if (fields.length && isWord(el, 't') && !fields.at(-1).result) fields.at(-1).nested = true;
    if (isWord(el, 'bookmarkStart') || isWord(el, 'bookmarkEnd')) {
      if (++marks > limits.objects * 4) { overflow = true; return; }
      const raw = attr(el, 'id');
      const id = /^\d{1,10}$/.test(raw) ? Number(raw) : null;
      if (isWord(el, 'bookmarkStart')) {
        const label = attr(el, 'name') ?? '';
        const name = /^FW(?:Equ|Ref)[a-f0-9]{32}$/.test(label) ? label : null;
        if (name) names.set(name, (names.get(name) || 0) + 1);
        if (ids.has(id)) ends.set(id, null);
        ids.add(id);
        const mark = { id, name, p, exact: isWord(el.parentNode, 'p') };
        if (starts.has(pos)) mark.exact = false;
        if (!starts.has(pos) || name) starts.set(pos, mark);
        else starts.get(pos).exact = false;
      } else {
        const valid = ids.has(id) && !ends.has(id) && isWord(el.parentNode, 'p');
        ends.set(id, valid ? { pos, p } : null);
      }
      return;
    }
    if (isMath(el, 'oMath') || isWord(el) && [
      'p', 't', 'fldChar', 'instrText', 'fldSimple', 'object', 'drawing', 'pict',
      'br', 'tab', 'cr', 'sym', 'delText', 'noBreakHyphen', 'softHyphen',
    ].includes(el.localName)) pos++;
    if (p && isWord(el) && ['br', 'cr', 'sym', 'delText', 'noBreakHyphen', 'softHyphen'].includes(el.localName))
      p.unsafe = true;
  }

  function collect(p, el, level, ctx) {
    if (story !== 'main' || ctx.box) return;
    const { entries, text } = p;
    const main = isWord(el.parentNode, 'body');
    const clean = main && !p.unsafe && !fields.length && !ranges.size;
    let fieldOrdinal = 0;
    if (level === 1 || level === 2) {
      // Tabs and page layout markers need not hide an ordinary heading.
      // Keep them disqualifying for exact field boundaries only.
      const visible = main && !p.headingUnsafe && !fields.length && !ranges.size && !!p.headingText;
      const known = visible && !entries.length;
      if (level === 1) {
        if (visible) h1++;
        chapter1 = known ? h1 : 0;
        chapter2 = 0;
      } else {
        if (visible) h2++;
        chapter2 = known ? h2 : 0;
      }
    }
    const base = { chapter1, chapter2, valid: false, name: null, target: null, scheme: null };
    const first = entries[0];
    const formula = first?.math && !first.item.readOnly ? first.item.id : null;
    const below = prior && prior.node === el.previousSibling && !level ? prior.id : null;
    prior = null;
    if (formula && entries.length === 1 && !p.unsafe && !fields.length) {
      const printed = /^\s*\[формула\]\s*\((\d{1,9}(?:[.-]\d{1,9}){0,4})\)\s*$/.exec(text.slice(first.offset));
      if (printed) candidates.push({ fact: { ...base, kind: 'manual', id: formula,
        formulaId: formula, number: printed[1] } });
      if (clean && text.trim() === '[формула]' && !wordChild(wordChild(el, 'pPr'), 'sectPr')) {
        let node = el;
        while (node.nextSibling?.nodeType === 3 && !node.nextSibling.data.trim()) node = node.nextSibling;
        prior = { node, id: formula };
      }
    }
    for (const entry of entries) {
      const f = entry.evidence;
      if (!f) continue;
      fieldOrdinal++;
      const mark = starts.get(f.start);
      const name = mark?.name ?? null;
      const code = f.instruction.slice(0, 256).replace(/^ +| +$/g, '');
      const ref = /^REF (FWEqu[a-f0-9]{32}) \\h$/.exec(code);
      const target = /^\s*REF\s+"?(FWEqu[a-f0-9]{32})\b/i.exec(code)?.[1] ?? null;
      const seq = /^SEQ FormulaWeaveH([12])([LR]) \\r ([1-9]\d{0,2}) \\# "'([1-9]\d{0,5})([.-])'0"$/.exec(code);
      const scheme = code === 'SEQ FormulaWeave' ? 'continuous.dot.right' :
        code === 'SEQ FormulaWeaveLeft' ? 'continuous.dot.left' :
        seq && +seq[3] <= 512 && +seq[4] <= 500000 ?
          'h' + seq[1] + (seq[5] === '.' ? '.dot.' : '.dash.') + (seq[2] === 'L' ? 'left' : 'right') : null;
      if (!name && !target && !/^\s*SEQ\s+"?FormulaWeave(?:Left|H[12][LR])?\b/i.test(code)) continue;
      const kind = target || name?.startsWith('FWRef') ? 'ref' : 'seq';
      const number = /^\d{1,6}(?:[.-]\d{1,3})?$/.test(f.text) ? f.text : null;
      const before = entry.offset;
      const prefix = text.slice(0, before);
      const wrapped = (prefix.endsWith(' (') || kind === 'seq' && prefix === '(') &&
        text[before + f.text.length] === ')' && text.slice(before,before + f.text.length) === f.text;
      let formulaId = null;
      if (kind === 'seq' && clean && wrapped && !level && before + f.text.length + 1 === text.length) {
        // record() added spaces to the placeholder for excerpts. The two
        // actual Word characters immediately after it must be space and "(".
        if (entries.length === 2 && formula && prefix.slice(first.offset) === ' [формула]  (')
          formulaId = formula;
        else if (entries.length === 1 && before === 1) formulaId = below;
      }
      const reliable = clean && wrapped && number && !f.nested && f.result && f.end && f.instruction.length <= 80;
      const plausible = reliable && scheme && formulaId &&
        (seq ? number.includes(seq[5]) : /^\d+$/.test(number));
      const exact = kind === 'ref' ? reliable && ref && name?.startsWith('FWRef') :
        plausible && name?.startsWith('FWEqu');
      const encoded = seq && scheme ? seq[4] + seq[5] + seq[3] : null;
      const fact = { ...base, kind, id: entry.item.id, formulaId, name, number: clean ? number : null,
        scheme, target, fieldOrdinal, uncertain: !clean, encoded: clean ? encoded : null,
        canSuggest: !!(plausible && !mark && (!encoded || encoded === number)) };
      candidates.push({ fact, mark, end: f.end, p, exact });
    }
  }

  function finishFacts() {
    for (const { fact, mark, end, p, exact } of candidates) {
      const close = ends.get(mark?.id);
      fact.valid = !!(exact && !overflow && mark?.exact && mark.id !== null &&
        mark.p === p && close?.p === p && close.pos === end && names.get(fact.name) === 1);
      if (overflow) fact.canSuggest = false;
      state.facts.push(Object.freeze(fact));
    }
  }

  function setSection(title, level = 0) {
    section = Object.freeze({ id: `s${index}.${paragraph}`, title, part, story, paragraph, level });
    state.sections.push(section);
    newSection = false;
  }
  function record(kind, node, ctx) {
    check(state.records.size < limits.objects, 'Слишком много объектов в документе.');
    if (!section) setSection(labels[story]);
    const math = kind === 'formula' ? analyze(doc, node, model.visibility) : null;
    const id = 'o' + (state.records.size + 1);
    const item = {
      id, objectId: id, kind, story, part, paragraph: ctx.p?.id ?? 0, note: ctx.note ?? null,
      place: ctx.table ? 'table' : ctx.box ? 'textbox' : story, table: ctx.table?.id ?? null,
      row: ctx.table?.row ?? null, column: ctx.table?.column ?? null,
      sectionId: section.id, section: section.title, context: '', number: null,
      ordinal: math ? ++state.ordinal : null, text: math?.text ?? '', omml: math?.omml ?? null,
      shapes: Object.freeze(math?.shapes ?? []),
      readOnly: separate[kind] || ctx.reason || (fields.length && inField) ||
        (ranges.size && changed) || (math && pathRestriction(node, doc.root, ctx.box)) || math?.reason || '',
    };
    const entry = { item, doc, math, node, offset: ctx.p?.text.length ?? 0 };
    state.records.set(id, entry);
    ctx.p?.entries.push(entry);
    if (math && ctx.p) ctx.p.text += ' [формула] ';
    if (math && !ctx.p && story !== 'standalone') item.readOnly ||= 'Формула вне абзаца Word.';
    return entry;
  }

  function beginField(el, ctx, simple) {
    const entry = record('field', el, ctx);
    const { item } = entry;
    if (fields.length) fields.at(-1).nested = true;
    fields.push({ item, simple, result: simple, instruction: simple ? attr(el, 'instr') ?? '' : '', text: '' });
    entry.evidence = Object.assign(fields.at(-1), {
      start: pos - 1, nested: fields.length > 1 ||
        ![null, 'false', 'off', '0'].includes(attr(el, 'fldLock')),
    });
    check(fields.length < 64, 'Слишком глубокая вложенность полей Word.');
  }
  function endField(simple) {
    const field = fields.pop();
    if (!field || field.simple !== simple) {
      state.invalidFields = true;
      return;
    }
    field.end = simple ? ++pos : pos;
    const { item, instruction, text } = field;
    item.field = /^\s*([A-Za-z]+)/.exec(instruction)?.[1].toUpperCase() ?? 'FIELD';
    if (['DDE', 'DDEAUTO', 'INCLUDETEXT', 'INCLUDEPICTURE', 'LINK', 'DATABASE'].includes(item.field))
      state.activeFields = true;
    item.value = compact(text).slice(0, 100);
    item.text = item.field + ' ' + item.value;
  }
  function visit(el, ctx) {
    const revision = !ctx.reason && revisionRestriction(el);
    if (revision) ctx = { ...ctx, reason: revision };
    const type = isWord(el, 'p') ? 'paragraph' : isWord(el, 'r') ? 'character' : isWord(el, 'tbl') ? 'table' : '';
    if (type && !ctx.reason) ctx = { ...ctx, reason: model.visibility(el, type) };
    observe(el, ctx);
    if (isWord(el, 'p')) {
      const p = { id: ++paragraph, entries: [], text: '', prose: false, unsafe: !!ctx.reason || !!fields.length, headingUnsafe: !!ctx.reason || !!fields.length };
      const level = ctx.table || ctx.box ? 0 : model.headingLevel(el);
      if (level >= 1 && level <= 9) {
        const title = compact(Array.from(walk(el)).filter(n => isWord(n, 't')).map(n => n.textContent).join(''));
        setSection(title.slice(0, 160) || `Заголовок в абзаце ${paragraph}`, level);
      } else if (newSection) setSection(labels[story]);
      for (const child of el.children) visit(child, { ...ctx, p });
      collect(p, el, level, ctx);
      previous = closeParagraph(p, previous);
      if (wordChild(wordChild(el, 'pPr'), 'sectPr')) newSection = true;
      return;
    }
    if (isMath(el, 'oMath')) {
      record('formula', el, ctx);
      return;
    }
    if (isWord(el, 'tbl')) {
      ctx = { ...ctx, table: { id: ++table, row: 0, column: 0, rowReason: model.visibility(el, 'table', true) } };
    }
    if (isWord(el, 'tr')) {
      const reason = ctx.reason || rowRestriction(el, ctx.table?.rowReason);
      if (reason) ctx = { ...ctx, reason };
      if (ctx.table) {
        ctx.table.row++;
        ctx.table.column = 0;
      }
    }
    if (isWord(el, 'tc') && ctx.table) ctx.table.column++;
    if (isWord(el) && ['comment', 'endnote', 'footnote'].includes(el.localName)) {
      ctx = { ...ctx, note: attr(el, 'id') };
      previous = '';
    }
    if (isWord(el, 't')) {
      const text = el.textContent;
      if (ctx.p) {
        ctx.p.text += text;
        if (!fields.length && isWord(el.parentNode, 'r') && isWord(el.parentNode.parentNode, 'p') && text.trim())
          ctx.p.headingText = true;
        if (!fields.length && /\p{L}/u.test(text)) ctx.p.prose = true;
      }
      for (const field of fields) if (field.result && field.text.length < 200) field.text += text.slice(0, 200);
      return;
    }
    if (isWord(el, 'fldChar')) {
      const type = attr(el, 'fldCharType');
      if (type === 'begin') beginField(el, ctx, false);
      else if (type === 'end') endField(false);
      else if (type === 'separate' && fields.length && !fields.at(-1).result) fields.at(-1).result = true;
      else {
        state.invalidFields = true;
        if (ctx.p) ctx.p.unsafe = true;
      }
      return;
    }
    if (isWord(el, 'instrText')) {
      const field = fields.at(-1);
      if (!field || field.result) {
        state.invalidFields = true;
        if (ctx.p) ctx.p.unsafe = true;
      }
      else if (field.instruction.length < 128) field.instruction += el.textContent.slice(0, 128);
      return;
    }
    if (isWord(el) && /^(?:perm|(?:moveFrom|moveTo|customXml\w+)Range)(Start|End)$/.test(el.localName)) {
      const key = el.localName.replace(/Start$|End$/, '') + ':' + attr(el, 'id');
      if (el.localName.endsWith('Start')) {
        if (ranges.has(key)) state.invalidFields = true;
        ranges.add(key);
      } else if (!ranges.delete(key)) state.invalidFields = true;
      return;
    }
    if (isWord(el, 'object') || el.localName === 'OLEObject') {
      record('ole', el, ctx);
      return;
    }
    if (isWord(el, 'drawing') || isWord(el, 'pict')) {
      const boxes = Array.from(textboxes(el));
      if (!boxes.length) {
        const embedded = Array.from(walk(el)).some(n => n.localName === 'OLEObject');
        record(embedded ? 'ole' : 'picture', el, ctx);
      }
      else for (const box of boxes) visit(box.content, {
        ...ctx, box: { ...box, outer: ctx.box }, reason: ctx.reason || box.reason,
      });
      return;
    }
    if (isAlternative(el)) {
      const choice = branchForSearch(el);
      if (choice) visit(choice, { ...ctx, reason: 'Есть альтернативные варианты разметки Word.' });
      return;
    }
    const simple = isWord(el, 'fldSimple');
    if (simple) beginField(el, ctx, true);
    const reason = ctx.reason || localRestriction(el);
    if (reason) ctx = { ...ctx, reason };
    for (const child of el.children) visit(child, ctx);
    if (simple) endField(true);
  }
  visit(doc.root, {});
  finishFacts();
  if (fields.length || ranges.size) state.invalidFields = true;
}

export function inventory(model) {
  const state = { records: new Map(), sections: [], ordinal: 0, facts: [] };
  let i = 0;
  for (const part of model.sources.keys()) readStory(model, part, ++i, state);
  const reason = state.invalidFields ? 'Не удалось определить границы полей или исправлений Word.' :
    state.activeFields ? 'В документе есть поля обращения к внешним данным.' : '';
  const readOnly = model.readOnly || reason;
  const objects = [];
  const sections = new Set();
  for (const { item } of state.records.values()) {
    item.readOnly ||= readOnly;
    objects.push(Object.freeze(item));
    sections.add(item.sectionId);
  }
  return {
    records: state.records, facts: Object.freeze(state.facts), readOnly, objects: Object.freeze(objects),
    sections: Object.freeze(state.sections.filter(s => sections.has(s.id))),
  };
}
