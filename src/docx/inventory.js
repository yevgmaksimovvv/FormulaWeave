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
    const { item } = record('field', el, ctx);
    fields.push({ item, simple, result: simple, instruction: simple ? attr(el, 'instr') ?? '' : '', text: '' });
    check(fields.length < 64, 'Слишком глубокая вложенность полей Word.');
  }
  function endField(simple) {
    const field = fields.pop();
    if (!field || field.simple !== simple) {
      state.invalidFields = true;
      return;
    }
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
    if (isWord(el, 'p')) {
      const p = { id: ++paragraph, entries: [], text: '', prose: false };
      const level = ctx.table || ctx.box ? 0 : model.headingLevel(el);
      if (level >= 1 && level <= 9) {
        const title = compact(Array.from(walk(el)).filter(n => isWord(n, 't')).map(n => n.textContent).join(''));
        setSection(title.slice(0, 160) || `Заголовок в абзаце ${paragraph}`, level);
      } else if (newSection) setSection(labels[story]);
      for (const child of el.children) visit(child, { ...ctx, p });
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
      else state.invalidFields = true;
      return;
    }
    if (isWord(el, 'instrText')) {
      const field = fields.at(-1);
      if (!field || field.result) state.invalidFields = true;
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
  if (fields.length || ranges.size) state.invalidFields = true;
}

export function inventory(model) {
  const state = { records: new Map(), sections: [], ordinal: 0 };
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
    records: state.records, readOnly, objects: Object.freeze(objects),
    sections: Object.freeze(state.sections.filter(s => sections.has(s.id))),
  };
}
