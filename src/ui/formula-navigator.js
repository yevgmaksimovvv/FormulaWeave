import { el } from '../docx/panel-view.js';
import { position, title } from '../docx/results.js';
import { kinds } from '../docx/vocabulary.js';

const candidate = 'Кандидат для проверки. Формула не подтверждена.';
const skipped = {
  field: 'Результаты полей пересчитывает Word.',
  picture: candidate,
  ole: 'Содержимое OLE не открывалось.',
};

function chapter(item, starts) {
  const part = item.story && item.story !== 'main' && item.part ? ' · ' + item.part : '';
  const paragraph = starts.get(item.sectionId);
  return (item.section || 'Без заголовка') + (paragraph ? ' · с абзаца ' + paragraph : '') + part;
}

function access(item, word) {
  if (item.kind === 'picture') return candidate;
  if (item.kind === 'ole') return skipped.ole;
  if (item.kind === 'field') return skipped.field;
  if (word) return 'Перейти в Word · ' + (item.readOnly || !item.slots.length ? 'только просмотр' : 'замена символов');
  return item.readOnly || item.formulaRestriction ? 'Только просмотр' : 'Править в копии';
}

// A Word scan gives counts, never addresses, for non-OfficeMath objects.
// Only DOCX can narrow its local search to those kinds.
export function showSkips(box, counts, { browse, missing = [], sections = [] }) {
  const starts = new Map(sections.map(s => [s.id, s.paragraph]));
  const notes = missing.map(item => {
    const row = el('li', '', [title(item), chapter(item, starts), position(item), item.readOnly].join(' · '));
    row.dataset.kind = 'formula';
    return row;
  });
  let total = missing.length;
  for (const [kind, description] of Object.entries(skipped)) {
    const n = counts[kind];
    if (!n) continue;
    total += n;
    const row = el('li');
    row.dataset.kind = kind;
    const label = kinds[kind] + ' · ' + n;
    if (browse) {
      const button = el('button', '', label);
      button.onclick = () => browse(kind);
      row.append(button);
    } else row.append(label);
    row.append('. ' + description);
    notes.push(row);
  }
  box.hidden = !total;
  box.open = false;
  box.querySelector('summary').textContent = 'Пропущенные объекты · ' + total;
  box.querySelector('ul').replaceChildren(...notes);
}

// Navigation changes the highlighted row, never the host selection or a
// binding. Only the row's existing action can use the current search ticket.
export function createNavigator($, turn, word = false) {
  const bar = $('nav');
  const prev = el('button', 'dw-prev', 'Предыдущий');
  const next = el('button', 'dw-next', 'Следующий');
  const status = el('span', 'dw-current');
  status.setAttribute('role', 'status');
  bar.append(prev, status, next);

  function clear() {
    bar.hidden = true;
    prev.onclick = next.onclick = null;
    status.textContent = '';
  }
  function draw(items, sections, offset, total, step = 0) {
    clear();
    if (!items.length) return;
    bar.hidden = false;
    const starts = new Map(sections.map(s => [s.id, s.paragraph]));
    const rows = Array.from($('rows').children);
    let current = -1;
    function select(i, focus) {
      if (current === i) return;
      rows[current]?.removeAttribute('aria-current');
      current = i;
      const row = rows[i];
      row.setAttribute('aria-current', 'true');
      prev.disabled = offset + i === 0;
      next.disabled = offset + i === total - 1;
      status.textContent = (offset + i + 1) + ' из ' + total;
      if (focus) queueMicrotask(() => {
        if (!row.isConnected || current !== i) return;
        row.focus({ preventScroll: true });
        row.scrollIntoView({ block: 'nearest' });
      });
    }
    function move(delta) {
      const i = current + delta;
      if (offset + i < 0 || offset + i >= total) return;
      if (rows[i]) select(i, true);
      else turn(delta);
    }
    prev.onclick = () => move(-1);
    next.onclick = () => move(1);
    items.forEach((item, i) => {
      const row = rows[i];
      row.dataset.kind = item.kind;
      row.tabIndex = -1;
      const location = row.querySelector(word ? '.wt-where' : '.dw-location');
      location.append(el('span', 'dw-chapter', chapter(item, starts)), el('span', 'dw-access', access(item, word)));
      row.addEventListener('focusin', () => select(i));
      row.onkeydown = event => {
        if (event.target !== row || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        move(event.key === 'ArrowDown' ? 1 : -1);
      };
    });
    select(step < 0 ? items.length - 1 : 0, step);
  }
  return { clear, draw };
}
