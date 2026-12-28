import * as core from '../core/index.js';
import { describe } from '../ui/description.js';
import { el, glyph } from './panel-view.js';
import { count, places, roles } from './vocabulary.js';

export function expression(view, label) {
  const box = el('div', 'dw-math');
  try {
    const { tree } = core.parseFormula(view.omml, 'omml');
    // В DOM попадает только результат локального генератора MathML, включая его
    // фиксированный набор тегов и атрибутов. Разметка DOCX остаётся в модели.
    const xml = view.mathml ?? core.serializeFormula(tree, 'mathml').text;
    const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
    if (root.namespaceURI !== 'http://www.w3.org/1998/Math/MathML' || root.localName !== 'math') throw Error();
    const math = document.importNode(root, true);
    math.setAttribute('aria-label', label + '. ' + describe(tree));
    box.append(math);
  } catch {
    box.append(el('span', 'dw-unavailable', 'Просмотр недоступен'));
  }
  const color = view.color ?? view.style?.before;
  if (color) box.append(el('div', 'dw-color', label + ' · ' + color));
  return box;
}

export function comparison(change) {
  const before = expression(change.before, 'До');
  const after = expression(change.after, 'После');
  const arrow = el('span', 'dw-arrow');
  arrow.innerHTML = glyph('arrow');
  // При явном цвете формулы подсветка разницы исказила бы предпросмотр.
  if (before.querySelector('[mathcolor]') || after.querySelector('[mathcolor]')) return [before, arrow, after];
  const tokens = 'mi, mn, mo, mtext';
  const from = before.querySelectorAll(tokens);
  const to = after.querySelectorAll(tokens);
  if (from.length === to.length) from.forEach((node, i) => {
    if (node.textContent === to[i].textContent) return;
    node.classList.add('dw-removed');
    to[i].classList.add('dw-added');
  });
  return [before, arrow, after];
}

export function position(hit) {
  const story = hit.story === 'main' ? '' : places[hit.story] + (hit.note ? ' ' + hit.note : '') + ' · ';
  if (hit.table) return story + `Таблица ${hit.table} · ячейка ${hit.row}, ${hit.column}`;
  if (hit.place === 'textbox') return story + 'Надпись · абз. ' + hit.paragraph;
  return story + `Абзац ${hit.paragraph}`;
}

export function title(hit) {
  if (hit.kind !== 'formula') return hit.field || (hit.kind === 'ole' ? 'Объект OLE' : 'Рисунок');
  return hit.number ? `Формула (${hit.number})` : `Формула № ${hit.ordinal}`;
}

export function groupMatches(hits) {
  const groups = new Map();
  for (const hit of hits) {
    if (!groups.has(hit.objectId)) groups.set(hit.objectId, []);
    groups.get(hit.objectId).push(hit);
  }
  return [...groups.values()];
}

function checkbox(label, group, { selected, toggle }) {
  const available = group.filter(hit => hit.style ? !hit.style.reason : hit.canReplace);
  const checked = available.filter(hit => selected.has(hit.id)).length;
  const box = el('input');
  box.type = 'checkbox';
  box.setAttribute('aria-label', label);
  box.checked = checked > 0 && checked === available.length;
  box.indeterminate = checked > 0 && !box.checked;
  box.disabled = !available.length;
  box.onchange = () => toggle(available.map(hit => hit.id), box.checked);
  return box;
}

function detailsFor(group, opts) {
  const hit = group[0];
  const details = el('details', 'dw-detail');
  const summary = el('summary');
  summary.append(document.createTextNode(title(hit)));
  summary.insertAdjacentHTML('beforeend', glyph('menu'));
  const info = [hit.section, roles[hit.role], hit.context].filter(Boolean).join(' · ');
  details.append(summary, el('p', '', info));
  if (group.length > 1) details.open = true;
  group.forEach((entry, i) => {
    const label = `Вхождение ${i + 1} · ${roles[entry.role] ?? entry.matched}`;
    if (group.length > 1 && opts.batch) {
      const row = el('label', 'dw-tick');
      const box = checkbox(label, [entry], opts);
      box.dataset.hit = entry.id;
      row.append(box, label);
      details.append(row);
    }
    if (!opts.notation && !entry.notation && !entry.style && !opts.review && entry.canReplaceFragment) {
      const button = el('button', 'dw-fragment', group.length > 1 ? `Править фрагмент ${i + 1}` : 'Править фрагмент');
      button.onclick = () => opts.edit(entry, 'fragment');
      details.append(button);
    }
  });
  return details;
}

export function resultRow(group, change, opts) {
  const hit = group[0];
  const row = el('div', 'dw-row');
  row.dataset.id = hit.objectId;
  const heading = title(hit);
  const where = position(hit);
  const pick = el(opts.batch ? 'label' : 'span', 'dw-check');
  if (opts.batch) pick.append(checkbox(`Выбрать. ${heading}. ${where}`, group, opts));
  else if (opts.review) pick.innerHTML = glyph('checked');
  const location = el('div', 'dw-location');
  location.append(detailsFor(group, opts), el('span', '', where));
  const descriptions = new Set();
  for (const entry of group) {
    if (!entry.notation) continue;
    const { label, face, alphabet } = entry.notation;
    descriptions.add([label, alphabet, face, roles[entry.role], entry.section].filter(Boolean).join(' · '));
  }
  for (const description of descriptions) location.append(el('span', 'dw-notation', description));
  if (group.length > 1) location.append(el('span', '', count(group.length, 'вхождение', 'вхождения', 'вхождений')));
  const action = el('button', 'dw-edit');
  action.innerHTML = glyph('edit');
  action.title = 'Открыть в редакторе';
  action.setAttribute('aria-label', action.title + '. ' + heading);
  action.hidden = !!opts.notation || !!hit.notation || !!hit.style || !!change?.after.color || !hit.omml;
  action.onclick = () => opts.edit(hit, 'formula');
  row.append(pick, location);
  if (change) row.append(...comparison(change));
  else {
    row.append(hit.omml ? expression(hit, 'До') : el('div', 'dw-text', hit.text));
    if (opts.batch) row.append(el('span', 'dw-arrow'), el('span', 'dw-unchanged', 'Без изменений'));
  }
  row.append(action);
  const restrictions = [...new Set(group.map(h => h.readOnly).filter(Boolean))];
  if (hit.style?.reason && !restrictions.includes(hit.style.reason)) restrictions.push(hit.style.reason);
  if (!hit.style && !hit.readOnly && hit.formulaRestriction) restrictions.push(hit.formulaRestriction);
  if (restrictions.length) {
    const reason = el('p', 'dw-restriction', restrictions.join(' '));
    if (opts.batch && hit.style?.reason) {
      reason.id = 'dw-reason-' + hit.id;
      pick.querySelector('input').setAttribute('aria-describedby', reason.id);
    }
    row.append(reason);
  }
  return row;
}
