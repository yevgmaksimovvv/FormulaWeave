import { demoDocx, limits, openDocx } from './index.js';
import { createDialog, linkEditor } from './editor-link.js';
import { setupFilters } from './filters.js';
import { createPanel, el, glyph } from './panel-view.js';
import { groupMatches, resultRow } from './results.js';
import { count, editCount, formulaCount } from './vocabulary.js';
import { copyName, saveDocx } from './save.js';

const pageSize = 12;
const plural = new Intl.PluralRules('ru');

export function attachDocx(editor) {
  const view = createPanel(editor);
  const { panel, $, fields } = view;
  const ask = createDialog($);
  const selected = new Set();
  let doc, groups = [], available = [], plan = null, total = 0, page = 0;
  let operation = 0, saved = -1, requested = -1, saving = false;
  let batch = false, committed = null, redoPreview = null, matchCount = 0;
  const filters = setupFilters(view, search, () => committed ? search() : render());
  const bridge = linkEditor(editor, {
    $, ask, current: () => doc, fileVersion: () => operation,
    pending: () => selected.size > 0, fail: showError, onApply: apply,
  });

  function message(id, text = '') {
    $(id).textContent = text;
    $(id).hidden = !text;
  }
  function showError(error) {
    message('alert', error instanceof DOMException ? 'Не удалось прочитать или сохранить файл. Проверьте доступ.' : error.message);
    $('alert').scrollIntoView({ block: 'nearest' });
  }
  function open(bytes, name, example) {
    const next = openDocx(bytes);
    function load() {
      doc = next;
      saved = -1;
      requested = -1;
      redoPreview = null;
      bridge.expire();
      $('start').hidden = true;
      $('document').hidden = false;
      $('open').hidden = $('save').hidden = $('history').hidden = false;
      $('name').textContent = name;
      total = doc.objects.filter(item => item.kind === 'formula').length;
      const stats = [formulaCount(total)];
      for (const [kind, ...labels] of [
        ['field', 'поле', 'поля', 'полей'], ['ole', 'объект OLE', 'объекта OLE', 'объектов OLE'],
        ['picture', 'рисунок', 'рисунка', 'рисунков'],
      ]) {
        const n = doc.objects.filter(item => item.kind === kind).length;
        if (n) stats.push(count(n, ...labels));
      }
      $('stats').textContent = stats.join(' · ');
      message('reason', [doc.readOnly, ...doc.warnings].filter(Boolean).join(' '));
      filters.load(doc.sections, example);
      requestAnimationFrame(() => fields.find.focus({ preventScroll: true }));
    }
    if (doc && ((doc.dirty && saved !== doc.revision) || selected.size)) {
      const unverified = doc.dirty && requested === doc.revision;
      ask({
        heading: 'Открыть другой документ?',
        content: [el('p', '', unverified
          ? 'Браузер не подтвердил сохранение копии. Проверьте загрузки перед открытием другого файла. История правок и отметки будут удалены.'
          : 'Текущая история правок и отмеченные замены будут удалены. Сначала скачайте копию, если хотите сохранить изменения.')],
        action: unverified ? 'Убрать историю и открыть' : 'Открыть другой', accept: load,
      });
    } else load();
  }
  async function read(file) {
    const id = ++operation;
    try {
      if (!file || !/\.docx$/i.test(file.name)) throw Error('Выберите один файл с расширением DOCX.');
      if (file.size > limits.archive) throw Error('Размер файла превышает 50 МиБ.');
      const bytes = await file.arrayBuffer();
      if (id === operation) open(bytes, file.name, false);
    } catch (error) { if (id === operation) showError(error); }
  }
  function search() {
    page = 0;
    selected.clear();
    committed = null;
    message('alert');
    let hits = [];
    batch = false;
    try {
      const q = filters.query();
      hits = doc.search(q);
      batch = !!q.symbol;
    } catch (error) {
      showError(error);
    }
    matchCount = hits.length;
    available = hits.filter(hit => hit.canReplace);
    groups = groupMatches(hits);
    render();
  }

  function toggle(entries, checked) {
    const active = document.activeElement;
    const id = active?.closest('.dw-row')?.dataset.id;
    const occurrence = active?.dataset.hit;
    for (const hit of entries) {
      if (checked) selected.add(hit.id);
      else selected.delete(hit.id);
    }
    render();
    const row = Array.from($('rows').children).find(item => item.dataset.id === id);
    const target = occurrence
      ? Array.from(row?.querySelectorAll('[data-hit]') ?? []).find(input => input.dataset.hit === occurrence)
      : row?.querySelector('.dw-check input');
    target?.focus({ preventScroll: true });
  }
  function summarize() {
    if (committed) return `Применено замен — ${committed.total}`;
    if (fields.kind.value !== 'formula') return 'Найдено объектов — ' + groups.length;
    return `Найдено ${groups.length} из ${total} ${plural.select(total) === 'one' ? 'формулы' : 'формул'}`;
  }
  function paginate() {
    const pages = Math.ceil(groups.length / pageSize);
    const bar = $('page');
    bar.hidden = pages < 2;
    if (bar.hidden) return;
    const range = el('span', '', `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, groups.length)} из ${groups.length}`);
    function move(step, text) {
      const button = el('button', '', text);
      button.disabled = page + step < 0 || page + step >= pages;
      button.onclick = () => {
        page += step;
        render();
        const enabled = Array.from(bar.querySelectorAll('button:enabled'));
        (enabled.find(b => b.textContent === text) ?? enabled[0])?.focus();
      };
      return button;
    }
    bar.replaceChildren(range, move(-1, 'Назад'), move(1, 'Дальше'));
  }
  function hint() {
    if (committed) return 'Изменения готовы. Скачайте копию или продолжите поиск.';
    if (!groups.length) return '';
    if (!batch) return fields.kind.value === 'formula'
      ? 'Введите символ для групповой замены. Карандаш открывает формулу в редакторе.' : '';
    const notes = [];
    if (available.length > limits.edits) notes.push('Сузьте поиск или отметьте до 5000 совпадений вручную.');
    else if (groups.length > pageSize) notes.push('Общий флажок выбирает доступные совпадения на всех страницах.');
    if (matchCount !== available.length) notes.push('Только для просмотра — ' + (matchCount - available.length) + '.');
    if (matchCount !== groups.length) notes.push('Всего вхождений — ' + matchCount + '.');
    return notes.join(' ');
  }

  function render() {
    plan = null;
    const checked = available.filter(hit => selected.has(hit.id));
    if (checked.length) {
      try {
        plan = doc.plan(checked.map(target => ({ target, text: fields.replace.value.trim() })));
        message('warning', plan.warnings.join(' '));
      } catch (error) {
        message('warning', error.message);
      }
    } else message('warning');
    message('hint', hint());
    const all = $('all');
    all.disabled = !available.length || available.length > limits.edits;
    all.checked = available.length > 0 && checked.length === available.length;
    all.indeterminate = checked.length > 0 && !all.checked;
    all.parentElement.hidden = !batch;
    $('undo').disabled = !doc.canUndo;
    $('redo').disabled = !doc.canRedo;
    $('save').disabled = saving || !!doc.readOnly || checked.length > 0;
    $('apply').hidden = !batch;
    $('apply').disabled = !plan;
    $('apply').textContent = checked.length ? 'Применить ' + editCount(checked.length) : 'Применить замены';
    $('continue').hidden = !committed;
    $('count').textContent = summarize();
    $('first').textContent = batch || committed ? 'До' : 'Содержимое';
    $('second').hidden = !batch && !committed;
    const results = panel.querySelector('.dw-results');
    results.classList.toggle('dw-review', !!committed);
    results.classList.toggle('dw-browse', !committed && !batch);
    const changes = new Map(((committed ?? plan)?.changes ?? []).map(change => [change.objectId, change]));
    const opts = { selected, toggle, batch, review: !!committed, edit: bridge.edit };
    $('rows').replaceChildren(...groups.slice(page * pageSize, (page + 1) * pageSize).map(group =>
      resultRow(group, changes.get(group[0].objectId), opts)));
    $('columns').hidden = !groups.length;
    paginate();
    const foot = $('foot');
    foot.replaceChildren();
    if (!groups.length) {
      const text = total || fields.kind.value !== 'formula' ? 'Совпадений нет. Измените условия поиска.'
        : 'Редактируемых формул нет. Проверьте другие типы объектов в фильтрах.';
      foot.append(el('p', '', text));
    } else {
      const info = el('span', 'dw-info');
      info.innerHTML = glyph('shield');
      info.append('Исходный файл останется без изменений');
      foot.append(info);
    }
    scheduleScroll();
  }
  // Появление подсказки меняет высоту самого наблюдаемого диалога.
  // Выполняем изменения после доставки уведомлений, один раз за кадр.
  let scrollFrame = null;
  function scheduleScroll() {
    if (scrollFrame !== null) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = null;
      updateScroll();
    });
  }
  function updateScroll() {
    if (panel.hidden) return;
    for (const math of panel.querySelectorAll('.dw-math')) {
      const clipped = math.scrollWidth > math.clientWidth + 1 || math.scrollHeight > math.clientHeight + 1;
      if (clipped) math.tabIndex = 0;
      else math.removeAttribute('tabindex');
      const hint = math.parentElement.querySelector('.dw-grid-scroll');
      if (hint) {
        hint.hidden = !clipped;
        if (clipped) math.setAttribute('aria-describedby', hint.id);
        else math.removeAttribute('aria-describedby');
      }
    }
  }
  const overflow = new ResizeObserver(scheduleScroll);
  overflow.observe(panel);
  overflow.observe($('dialog'));

  function showChanges(applied) {
    committed = applied;
    if (matchMedia('(max-width: 760px)').matches) filters.fold(true);
    selected.clear();
    available = [];
    page = 0;
    batch = false;
    const affected = new Set(applied.changes.map(change => change.objectId));
    groups = doc.search({ kind: 'formula' }).filter(hit => affected.has(hit.objectId)).map(hit => [hit]);
    render();
    requestAnimationFrame(() => $('save').focus());
  }
  function apply(prepared) {
    doc.apply(prepared);
    bridge.expire();
    redoPreview = null;
    message('alert');
    showChanges(prepared);
  }
  function travel(key) {
    try {
      doc[key]();
      const next = key === 'redo' && redoPreview;
      redoPreview = key === 'undo' ? committed : null;
      bridge.expire();
      if (next) showChanges(next);
      else search();
      $(key === 'undo' ? 'redo' : 'undo').focus();
      editor.notify(key === 'undo' ? 'Правка документа отменена.' : 'Правка документа повторена.', 'success');
    } catch (error) { showError(error); }
  }

  $('all').onchange = () => toggle(available, $('all').checked);
  $('apply').onclick = () => {
    try { apply(plan); }
    catch (error) { showError(error); }
  };
  $('continue').onclick = () => { filters.reset(); fields.find.focus(); };
  for (const key of ['undo', 'redo']) $(key).onclick = () => travel(key);
  panel.addEventListener('keydown', event => {
    if ($('dialog').open || event.isComposing || !(event.ctrlKey || event.metaKey) ||
      event.altKey || !['KeyZ', 'KeyY'].includes(event.code) || event.target.matches('input:not([type=checkbox])')) return;
    event.preventDefault();
    const key = event.code === 'KeyZ' && !event.shiftKey ? 'undo' : 'redo';
    if (doc && !$(key).disabled) travel(key);
  });

  $('demo').onclick = $('example').onclick = () => {
    operation++;
    try { open(demoDocx(), 'Период и температура.docx', true); }
    catch (error) { showError(error); }
  };
  $('pick').onclick = $('open').onclick = () => $('file').click();
  $('file').onchange = () => {
    const file = $('file').files[0];
    $('file').value = '';
    if (file) read(file);
  };
  panel.ondragover = event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    panel.classList.add('dw-dropping');
  };
  panel.ondragleave = event => { if (!panel.contains(event.relatedTarget)) panel.classList.remove('dw-dropping'); };
  panel.ondrop = event => {
    event.preventDefault();
    panel.classList.remove('dw-dropping');
    if (!$('dialog').open) read(event.dataTransfer.files.length === 1 ? event.dataTransfer.files[0] : null);
  };
  $('save').onclick = async () => {
    const source = doc;
    const revision = source.revision;
    try {
      saving = $('save').disabled = true;
      const result = await saveDocx(copyName($('name').textContent), () => {
        if (source !== doc || doc.revision !== revision || selected.size) throw Error('Документ изменился. Повторите сохранение.');
        return source.exportCopy();
      });
      if (source === doc && doc.revision === revision) {
        if (result.verified) saved = revision;
        else requested = revision;
      }
      message('alert');
      editor.notify(result.message, result.verified ? 'success' : 'info');
    } catch (error) {
      if (error.name !== 'AbortError') showError(error);
    } finally {
      saving = false;
      $('save').disabled = !!doc.readOnly || selected.size > 0;
      if (document.activeElement === document.body && !panel.hidden) $('save').focus({ preventScroll: true });
    }
  };
  $('open').hidden = $('save').hidden = $('history').hidden = true;
}
