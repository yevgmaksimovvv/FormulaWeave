import { createNavigator } from '../ui/formula-navigator.js';
import { el, options } from '../docx/panel-view.js';
import { groupNotation } from '../docx/notation-groups.js';
import { groupMatches } from '../docx/results.js';
import { editCount, formulaCount } from '../docx/vocabulary.js';
import { matchRow, showComparison } from './view.js';

const pageSize = 12;

export function setupSearch({ $, message }, tools, { go, commit, preparing, fail }) {
  const form = $('filters');
  const selected = new Set();
  const choice = $('notationGroup');
  let found = [];
  let scan, groups = [], hits = [], page = 0, batch = false;
  let preview, revision = 0, timer, pending = false;
  const visible = () => groups.slice(page * pageSize, (page + 1) * pageSize);

  const navigator = createNavigator($, step => {
    page += step;
    draw(step);
  }, true);
  const bar = $('page');
  const pageText = el('span');
  bar.append(pageText);
  const arrows = [-1, 1].map(step => {
    const button = el('button', '', step < 0 ? 'Назад' : 'Дальше');
    button.onclick = () => {
      page += step;
      draw();
      (button.disabled ? bar.querySelector('button:enabled') : button)?.focus();
    };
    bar.append(button);
    return { button, step };
  });

  function paginate() {
    const pages = Math.ceil(groups.length / pageSize);
    bar.hidden = pages < 2;
    if (bar.hidden) return;
    const start = page * pageSize;
    pageText.textContent = (start + 1) + '–' + Math.min(groups.length, start + pageSize) + ' из ' + groups.length;
    for (const { button, step } of arrows) {
      button.disabled = page + step < 0 || page + step >= pages;
    }
  }

  // The host confirms only the comparison. Never recreate the reader's
  // current page, checkboxes or navigation when an asynchronous reply lands.
  function displayPreview() {
    const changes = new Map(preview.changes.map(change => [change.item.id, change]));
    for (const row of $('rows').children) {
      const change = changes.get(row.dataset.id);
      if (change && !showComparison(row, change)) {
        preview = null;
        message('problem', 'Не удалось показать одну из замен. Исключите эту формулу.');
        return;
      }
    }
    $('apply').disabled = false;
  }

  function draw(step) {
    if (!scan) return;
    const active = document.activeElement;
    const focus = active?.dataset.choice;
    const bucket = visible();
    const available = batch ? bucket.flat().filter(hit => hit.canReplace) : [];
    const picked = available.filter(hit => selected.has(hit.id)).length;
    const all = $('all');
    all.checked = picked > 0 && picked === available.length;
    all.indeterminate = picked > 0 && !all.checked;
    all.disabled = !available.length || available.length > 128;
    $('search').classList.toggle('wt-browse', !batch);
    $('columns').hidden = !groups.length;
    $('before').textContent = batch ? 'До' : 'Формула в Word';
    $('apply').disabled = true;
    $('apply').textContent = selected.size ? 'Применить ' + editCount(selected.size) : 'Применить замены';
    message('picked', selected.size ? 'Выбрано ' + selected.size : '');
    const rows = bucket.map(group => matchRow(group, {
      selected, batch, toggle, go,
    }));
    const list = $('rows');
    list.replaceChildren(...rows);
    if (!groups.length) {
      const empty = el('div', 'wt-empty');
      empty.append(el('strong', '', scan.items.length ? 'Совпадений нет' : 'В основной части нет формул Word'),
        el('span', '', scan.items.length ? 'Измените символ, роль или раздел поиска.' :
          'Добавьте уравнение в редакторе и обновите список.'));
      list.append(empty);
    }
    if (pending) for (const jump of list.querySelectorAll('.wt-jump')) jump.setAttribute('aria-disabled', 'true');
    if (preview) displayPreview();
    if (focus) Array.from(list.querySelectorAll('[data-choice]')).find(box => box.dataset.choice === focus)?.focus({ preventScroll: true });
    paginate();
    if (batch) navigator.clear();
    else navigator.draw(bucket.map(group => group[0].item), scan.sections, page * pageSize, groups.length, step);
  }

  // Local filters and checkboxes remain editable while Word verifies the
  // previous proposal. Only the exact latest selection can enable Apply.
  async function check() {
    if (!scan || pending) return;
    const current = revision;
    const value = $('replace').value;
    const chosen = hits.filter(hit => selected.has(hit.id));
    if (!chosen.length || !value || chosen.length > 128) return;
    pending = true;
    preparing(true);
    message('problem', 'Word проверяет выбранные диапазоны…');
    try {
      const result = await tools.prepare(chosen, value);
      if (current !== revision || !scan) return;
      preview = result;
      message('problem', result.warnings.join(' '));
      displayPreview();
    } catch (error) {
      if (!scan) return;
      if (!tools.snapshot) fail(error);
      else if (current === revision) message('problem', error.message);
    } finally {
      pending = false;
      preparing(false);
      if (scan && current !== revision) schedule();
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (selected.size > 128) return message('problem', 'Оставьте не более 128 совпадений для одной замены.');
    if (!selected.size) return;
    if (!$('replace').value) return message('problem', 'Укажите новое обозначение в поле «Заменить на».');
    timer = setTimeout(check, 130);
  }

  function changed() {
    tools.discardPreview?.();
    revision++;
    clearTimeout(timer);
    preview = null;
    message('problem');
    $('apply').disabled = true;
  }

  function toggle(entries, checked) {
    if (!scan || !batch) return;
    changed();
    for (const entry of entries) {
      if (checked) selected.add(entry.id);
      else selected.delete(entry.id);
    }
    draw();
    schedule();
  }

  function filter(choose = false) {
    if (!scan) return;
    changed();
    page = 0;
    selected.clear();
    const mode = $('notation').value;
    const repeat = mode === 'repeats';
    form.classList.toggle('wt-notation', !!mode);
    form.classList.toggle('wt-repeats', repeat);
    $('symbol').disabled = repeat;
    $('symbol').placeholder = mode === 'symbols' ? 'Все буквы' : 'T';
    for (const key of ['similar', 'includeSkipped']) form.elements.namedItem(key).disabled = !!mode;
    if (choose !== true) {
      found = [];
      choice.replaceChildren(new Option('Все группы', ''));
    }
    const query = Object.fromEntries(new FormData(form));
    delete query.notationGroup;
    delete query.replace;
    query.symbol = (query.symbol || '').trim();
    query.number = query.number.trim();
    const section = scan.sections.find(s => s.id === query.sectionId);
    message('section-start', section ? 'С абзаца ' + section.paragraph : '');
    hits = [];
    batch = !mode && !!query.symbol;
    let caption = '';
    try {
      if (choose !== true) found = tools.search(query);
      if (mode) {
        const result = groupNotation(found, mode, choice.value);
        if (choose !== true) {
          const fragment = document.createDocumentFragment();
          for (const group of result.groups) fragment.append(new Option(group.label, group.value));
          choice.append(fragment);
        }
        const current = result.groups.find(group => group.value === choice.value);
        caption = current?.label || '';
        batch = mode === 'symbols' && !!current;
        hits = result.hits;
      } else hits = found;
    } catch (error) { message('problem', error.message); }
    choice.disabled = !mode || choice.options.length < 2;
    $('replace').disabled = !!mode && !batch;
    groups = groupMatches(hits);
    const matching = groups.length === 1 && scan.items.length === 1 ?
      'Найдена 1 формула' : 'Найдено ' + groups.length + ' из ' + scan.items.length + ' формул';
    $('count').textContent = batch || Object.values(query).some(Boolean) ? matching : formulaCount(groups.length);
    const notes = [];
    const locked = hits.filter(hit => !hit.canReplace).length;
    if (caption) notes.push(caption + '.');
    if (repeat) notes.push('Повторы доступны только для просмотра.');
    else if (mode && !batch && groups.length) notes.push('Для замены выберите одну группу. Похожие буквы разных алфавитов показаны отдельно.');
    else if (!batch && groups.length) notes.push('Введите символ и замену, затем отметьте совпадения.');
    if (batch && locked) notes.push('Только для просмотра — ' + locked + '.');
    if (groups.length > pageSize && batch) notes.push('Общий флажок выбирает совпадения на текущей странице.');
    if (batch && hits.length !== groups.length) notes.push('Всего вхождений — ' + hits.length + '.');
    message('hint', notes.join(' '));
    draw();
  }

  function fold(collapsed) {
    form.classList.toggle('wt-folded', collapsed);
    $('fold').textContent = collapsed ? 'Раскрыть' : 'Свернуть';
    $('fold').setAttribute('aria-expanded', String(!collapsed));
  }
  $('fold').onclick = () => fold(!form.classList.contains('wt-folded'));
  $('reset').onclick = () => {
    form.reset();
    $('extra').open = false;
    fold(false);
    filter();
    $('symbol').focus();
  };
  form.onsubmit = event => event.preventDefault();
  form.oninput = event => {
    if (event.isComposing) return changed();
    if (event.target === $('notation')) {
      $('symbol').value = '';
      $('replace').value = '';
    }
    if (event.target !== $('replace')) return filter(event.target === choice);
    changed();
    draw();
    schedule();
  };
  $('notation').oninput = form.oninput;
  form.oncompositionend = filter;
  $('all').onchange = () => toggle(visible().flat().filter(hit => hit.canReplace), $('all').checked);
  $('apply').onclick = () => {
    if (!preview || pending || preview.total !== selected.size || $('apply').disabled) return;
    const approved = preview;
    commit(() => tools.apply(approved), result => 'Применено замен — ' + result.count);
  };

  function clear(clearFilters) {
    changed();
    scan = null;
    navigator.clear();
    selected.clear();
    groups = hits = found = [];
    choice.replaceChildren();
    $('rows').replaceChildren();
    $('apply').textContent = 'Применить замены';
    $('all').checked = $('all').indeterminate = false;
    bar.hidden = true;
    pageText.textContent = '';
    $('sectionId').replaceChildren();
    message('section-start');
    $('count').textContent = '';
    message('picked');
    message('hint');
    if (clearFilters) {
      form.reset();
      $('extra').open = false;
      fold(false);
    }
  }
  return {
    clear,
    load(data) {
      scan = data;
      options($('sectionId'), 'Все разделы', Object.fromEntries(scan.sections.map(s =>
        [s.id, s.title + ' · с абзаца ' + s.paragraph])));
      // Section IDs are paragraph offsets. Never replay one against a new scan.
      filter();
    },
  };
}
