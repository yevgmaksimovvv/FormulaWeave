import { createNavigator, showSkips } from '../ui/formula-navigator.js';
import { setupNumberReport } from './number-report.js';
import { createProcessor } from './processor.js';
import { demoDocx, limits, pageSize } from './index.js';
import { createDialog, linkEditor } from './editor-link.js';
import { setupFilters } from './filters.js';
import { createPanel, el, glyph } from './panel-view.js';
import { resultRow } from './results.js';
import { count, editCount, formulaCount } from './vocabulary.js';
import { copyName, saveDocx } from './save.js';

const plural = new Intl.PluralRules('ru');

export function attachDocx(editor, opened) {
  const view = createPanel(editor);
  const { panel, $, fields } = view;
  const ask = createDialog($);
  const navigator = createNavigator($, step => {
    page += step;
    render({ move: true, step });
  });
  const selected = new Set();
  let service, doc, results, plan = null, total = 0, page = 0;
  let operation = 0, saved = -1, requested = -1, batch = false;
  let opening, cancelOffer, lock, update, indicator, exporting;
  const filters = setupFilters(view, search, () => results?.applied ? search() : render());
  const report = setupNumberReport($, command, exclusive, showError, scheduleScroll);
  const bridge = linkEditor(editor, {
    $, ask, current: () => doc, fileVersion: () => operation,
    command(type, data) {
      if (type === 'cancel') return command(type, data);
      return exclusive('Проверяем формулу…', () => command(type, data));
    },
    pending: () => selected.size > 0, fail: showError, onApply: apply,
    refresh() { plan = null; render(); },
  });

  async function command(type, data, signal) {
    const source = doc;
    const response = await service.execute({
      type, documentId: source.documentId, revision: source.revision, ...data,
    }, signal);
    if (source !== doc) throw new DOMException('Документ сменился.', 'AbortError');
    return response;
  }

  function controls() {
    const busy = !!(lock || update);
    $('document').setAttribute('aria-busy', String(busy));
    panel.setAttribute('aria-busy', String(busy || !!opening));
    $('filters').inert = !!lock;
    $('nav').inert = $('rows').inert = $('page').inert = busy;
    $('diagnose').disabled = busy || !doc;
    $('report').inert = busy;
    $('skips').inert = busy || selected.size > 0;
    $('single').disabled = $('open').disabled = $('example').disabled = !!lock;
    $('undo').disabled = busy || !doc?.canUndo;
    $('redo').disabled = busy || !doc?.canRedo;
    $('save').disabled = busy || !doc || !!doc.readOnly || selected.size > 0;
    $('apply').disabled = busy || !plan;
    $('continue').disabled = busy;
    $('all').disabled = !batch || busy || !results?.available || results.available > limits.edits;
    const stage = opening?.stage || lock || update?.stage;
    clearTimeout(indicator);
    const stoppable = service?.mode === 'worker' && (exporting || update?.preview);
    $('stop').hidden = !opening && !stoppable;
    $('stop').textContent = opening ? 'Отменить открытие' : exporting ? 'Отменить выгрузку' : 'Снять отметки';
    if (!stage) $('progress').hidden = true;
    else {
      $('stage').textContent = stage;
      if (opening) $('progress').hidden = false;
      else indicator = setTimeout(() => { $('progress').hidden = false; }, 200);
    }
  }

  async function exclusive(stage, action) {
    if (lock || update || !doc) throw Error('Дождитесь завершения операции DOCX.');
    lock = stage;
    controls();
    try { return await action(); }
    finally { lock = null; controls(); }
  }

  function message(id, text = '') {
    $(id).textContent = text;
    $(id).hidden = !text;
  }
  function showError(error) {
    if (error.name === 'AbortError') return;
    message('alert', error instanceof DOMException ? 'Не удалось прочитать или сохранить файл. Проверьте доступ.' : error.message);
    $('alert').scrollIntoView({ block: 'nearest' });
  }
  function failed(owner, error) {
    if (owner !== service) return;
    // A late open must not replace the warning about losing this session.
    cancelOffer?.();
    stopOpening();
    update = service = doc = results = plan = null;
    report.reset();
    selected.clear();
    bridge.expire();
    delete panel.dataset.processor;
    $('start').hidden = false;
    $('document').hidden = $('open').hidden = $('save').hidden = $('history').hidden = true;
    $('rows').replaceChildren();
    navigator.clear();
    $('skips').querySelector('ul').replaceChildren();
    controls();
    showError(error);
  }

  function stopOpening() {
    opening?.candidate?.dispose();
    opening = null;
    controls();
  }
  $('stop').onclick = () => {
    if (opening) return stopOpening();
    // Running code in the active Worker owns the history. Discard its result
    // without terminating that Worker or dispatching a mutating command.
    if (exporting) {
      exporting.abort();
    } else if (update?.preview) {
      selected.clear();
      render();
    }
  };

  function offer(job, next) {
    const { candidate, name, example } = job;
    function load() {
      if (operation !== job.id || candidate.closed) throw Error('Откройте файл заново.');
      cancelOffer = null;
      service?.dispose();
      service = candidate;
      panel.dataset.processor = candidate.mode;
      doc = next;
      report.reset();
      saved = -1;
      requested = -1;
      bridge.expire();
      $('start').hidden = true;
      $('document').hidden = false;
      $('open').hidden = $('save').hidden = $('history').hidden = false;
      $('name').textContent = name;
      total = doc.counts.formula;
      const stats = [formulaCount(total)];
      const copy = el('span', 'dw-processor');
      copy.id = 'dw-copy';
      copy.dataset.number = String(job.id);
      for (const [kind, ...labels] of [
        ['field', 'поле', 'поля', 'полей'], ['ole', 'объект OLE', 'объекта OLE', 'объектов OLE'],
        ['picture', 'рисунок', 'рисунка', 'рисунков'],
      ]) {
        const n = doc.counts[kind];
        if (n) stats.push(count(n, ...labels));
      }
      $('stats').title = candidate.mode === 'worker' ? 'Фоновая обработка DOCX' : 'Обработка DOCX в основном потоке';
      $('stats').setAttribute('aria-description', $('stats').title);
      $('stats').replaceChildren(stats.join(' · '), el('span', 'dw-processor', $('stats').title), copy);
      describeCopy();
      message('reason', [doc.readOnly, ...doc.warnings].filter(Boolean).join(' '));
      showSkips($('skips'), doc.counts, {
        browse(kind) {
          filters.reset(false, kind);
          fields.kind.focus();
        },
      });
      filters.load(doc.sections, example);
      if (!example) opened?.(name);
      requestAnimationFrame(() => {
        if (service === candidate && !panel.hidden) fields.find.focus({ preventScroll: true });
      });
    }
    if (doc && ((doc.dirty && saved !== doc.revision) || selected.size)) {
      const unverified = doc.dirty && requested === doc.revision;
      cancelOffer = ask({
        heading: 'Открыть другой документ?',
        content: [el('p', '', unverified
          ? 'Браузер не подтвердил сохранение копии. Проверьте загрузки перед открытием другого файла. История правок и отметки будут удалены.'
          : 'Текущая история правок и отмеченные замены будут удалены. Сначала сохраните копию, если хотите сохранить изменения.')],
        action: unverified ? 'Убрать историю и открыть' : 'Открыть другой', accept: load,
        cancel() {
          cancelOffer = null;
          candidate.dispose();
        },
      });
    } else load();
  }
  async function read(file, example = false) {
    if (lock || (doc && $('dialog').open)) return;
    stopOpening();
    const job = opening = { id: ++operation, example, stage: 'Читаем файл…' };
    message('alert');
    controls();
    try {
      if (!example && (!file || !/\.docx$/i.test(file.name))) throw Error('Выберите один файл с расширением DOCX.');
      if (file?.size > limits.archive) throw Error('Размер файла превышает 50 МиБ.');
      job.name = example ? 'Период и температура.docx' : file.name;
      const bytes = example ? demoDocx() : await file.arrayBuffer();
      if (job !== opening) return;
      job.stage = 'Проверяем документ и собираем список формул…';
      controls();
      const candidate = job.candidate = createProcessor(error => failed(candidate, error));
      const next = await candidate.execute({ type: 'open', bytes });
      if (job !== opening) return;
      if (lock || (doc && $('dialog').open)) throw Error('Завершите текущую операцию и откройте файл заново.');
      opening = null;
      offer(job, next);
    } catch (error) {
      job.candidate?.dispose();
      if (job === opening) {
        opening = null;
        showError(error);
      }
    } finally { controls(); }
  }
  function search() {
    page = 0;
    selected.clear();
    plan = results = null;
    $('rows').replaceChildren();
    message('warning');
    message('hint');
    message('alert');
    batch = false;
    return render();
  }

  async function toggle(ids, checked) {
    const active = document.activeElement;
    const id = active?.closest('.dw-row')?.dataset.id;
    const occurrence = active?.dataset.hit;
    for (const key of ids) {
      if (checked) selected.add(key);
      else selected.delete(key);
    }
    if (!await render()) return;
    const row = Array.from($('rows').children).find(item => item.dataset.id === id);
    const target = occurrence
      ? Array.from(row?.querySelectorAll('[data-hit]') ?? []).find(input => input.dataset.hit === occurrence)
      : row?.querySelector('.dw-check input');
    target?.focus({ preventScroll: true });
  }
  function summarize(groupCount) {
    if (results?.applied && results.styled) return 'Формул с новым цветом — ' + results.applied;
    if (results?.applied) return `Применено замен — ${results.applied}`;
    if (fields.kind.value !== 'formula') return 'Найдено объектов — ' + groupCount;
    return `Найдено ${groupCount} из ${total} ${plural.select(total) === 'one' ? 'формулы' : 'формул'}`;
  }
  function paginate(groupCount) {
    const pages = Math.ceil(groupCount / pageSize);
    const bar = $('page');
    bar.hidden = pages < 2;
    if (bar.hidden) return;
    const range = el('span', '', `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, groupCount)} из ${groupCount}`);
    function move(step, text) {
      const button = el('button', '', text);
      button.disabled = page + step < 0 || page + step >= pages;
      button.onclick = async () => {
        page += step;
        if (!await render({ move: true })) return;
        const enabled = Array.from(bar.querySelectorAll('button:enabled'));
        (enabled.find(b => b.textContent === text) ?? enabled[0])?.focus();
      };
      return button;
    }
    bar.replaceChildren(range, move(-1, 'Назад'), move(1, 'Дальше'));
  }
  function hint({ applied, available, groupCount, matchCount }) {
    if (applied) return 'Изменения готовы. Сохраните копию DOCX или продолжите поиск.';
    if (!groupCount) return '';
    if (results.notation === 'repeats') return 'Сравните структуру формул. Замена повторов недоступна.';
    if (results.notation && !batch) return 'Выберите группу, чтобы проверить отдельные вхождения перед заменой.';
    if (!batch) return fields.kind.value === 'formula'
      ? 'Введите символ для групповой замены. Карандаш открывает формулу в редакторе.' : '';
    const notes = [];
    if (results.style) notes.push('Отметьте формулы для сравнения с образцом ' + results.style + '.');
    if (available > limits.edits) notes.push('Сузьте поиск или отметьте до 5000 совпадений вручную.');
    else if (groupCount > pageSize) notes.push('Общий флажок выбирает доступные совпадения на всех страницах.');
    if (matchCount !== available) notes.push('Только для просмотра — ' + (matchCount - available) + '.');
    if (matchCount !== groupCount) notes.push('Всего вхождений — ' + matchCount + '.');
    return notes.join(' ');
  }

  // A new filter or replacement can arrive before an old reply. Only the
  // latest view may publish a plan, warnings or a page of results.
  async function render({ move, all, step } = {}) {
    update?.controller.abort();
    const job = update = {
      controller: new AbortController(),
      preview: !lock && (all || selected.size),
      stage: !results ? 'Ищем совпадения…' : 'Готовим предпросмотр…',
    };
    const request = (type, data) => command(type, data, job.controller.signal);
    const previous = plan;
    plan = null;
    controls();
    try {
      if (!results) {
        const query = filters.query();
        const found = await request('search', { query });
        if (update !== job) return;
        results = { ...found, style: query.style, notation: query.notation };
        if (query.notation) filters.groups(found.notationGroups, query.notationGroup);
        batch = query.notation
          ? query.notation === 'symbols' && !!query.notationGroup && fields.notationGroup.value === query.notationGroup
          : !!(query.symbol || query.style);
      }
      const { searchId } = results;
      if (all) {
        const { targetIds } = await request('all', { searchId });
        if (update !== job) return;
        for (const id of targetIds) selected.add(id);
      }
      let prepared = move ? previous : null;
      if (!move && selected.size) {
        const edit = results.style ? { scope: 'style', color: results.style } : { text: fields.replace.value.trim() };
        try {
          prepared = await request('prepare', { edits: Array.from(selected, targetId => ({ targetId, ...edit })) });
          if (update !== job) return;
          message('warning', prepared.warnings.join(' '));
        } catch (error) {
          if (update !== job) return;
          message('warning', error.message);
        }
      } else if (!move) {
        if (previous) await request('cancel', { planId: previous.planId });
        if (update !== job) return;
        message('warning');
      }
      const visible = await request('page', { searchId, page, planId: prepared?.planId });
      if (update !== job) return;
      draw(visible, prepared, step);
      plan = prepared;
      return true;
    } catch (error) {
      if (update !== job) return;
      results = null;
      selected.clear();
      message('warning');
      showError(error);
      draw({ groups: [], changes: [] });
    } finally {
      if (update === job) { update = null; controls(); }
    }
  }

  function draw(visible, prepared, step) {
    const { available = 0, groupCount = 0, applied: committed } = results ?? {};
    message('hint', [prepared && (results.style ? 'Формул для смены цвета — ' : 'Формул для замены в копии — ') + prepared.affectedFormulas + '.',
      hint(results ?? {})].filter(Boolean).join(' '));
    const all = $('all');
    all.checked = available > 0 && selected.size === available;
    all.indeterminate = selected.size > 0 && !all.checked;
    all.parentElement.hidden = !batch;
    $('apply').hidden = !batch;
    $('apply').textContent = results?.style ? 'Изменить цвет (' + selected.size + ')'
      : selected.size ? 'Применить ' + editCount(selected.size) : 'Применить замены';
    $('continue').hidden = !committed;
    $('count').textContent = summarize(groupCount);
    $('first').textContent = batch || committed ? 'До' : 'Содержимое';
    $('second').hidden = !batch && !committed;
    const list = panel.querySelector('.dw-results');
    list.classList.toggle('dw-review', !!committed);
    list.classList.toggle('dw-browse', !committed && !batch);
    const changes = new Map(visible.changes.map(change => [change.objectId, change]));
    const opts = { selected, toggle, batch, notation: results?.notation, review: !!committed, edit: bridge.edit };
    $('rows').replaceChildren(...visible.groups.map(group => resultRow(group, changes.get(group[0].objectId), opts)));
    $('columns').hidden = !groupCount;
    paginate(groupCount);
    if (batch || committed) navigator.clear();
    else navigator.draw(visible.groups.map(group => group[0]), doc.sections, page * pageSize, groupCount, step);
    const foot = $('foot');
    foot.replaceChildren();
    if (!groupCount) {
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

  function describeCopy() {
    const copy = $('copy');
    copy.textContent = 'Копия №' + copy.dataset.number + ' · изменено формул — ' + doc.changedFormulas;
  }

  async function changed(next) {
    const { results: review, ...status } = next;
    doc = { ...doc, ...status };
    report.reset();
    describeCopy();
    bridge.expire();
    message('alert');
    plan = null;
    filters.groups();
    if (!review) return search();
    results = review;
    if (matchMedia('(max-width: 760px)').matches) filters.fold(true);
    selected.clear();
    page = 0;
    batch = false;
    if (await render()) requestAnimationFrame(() => { if (!panel.hidden && !update) $('save').focus(); });
  }
  function apply(prepared) {
    return exclusive('Применяем замены…', async () => {
      const { documentId, revision, planId } = prepared;
      if (doc.documentId !== documentId || doc.revision !== revision) throw Error('План устарел. Проверьте замену заново.');
      await changed(await command('confirm', { planId }));
    });
  }
  async function travel(key) {
    try {
      await exclusive('Обновляем документ…', async () => changed(await command(key)));
      $(key === 'undo' ? 'redo' : 'undo').focus();
      editor.notify(key === 'undo' ? 'Правка документа отменена.' : 'Правка документа повторена.', 'success');
    } catch (error) { showError(error); }
  }

  $('all').onchange = () => $('all').checked ? render({ all: true }) : toggle(selected, false);
  $('apply').onclick = () => apply(plan).catch(showError);
  $('continue').onclick = () => { filters.reset(); fields.find.focus(); };
  for (const key of ['undo', 'redo']) $(key).onclick = () => travel(key);
  panel.addEventListener('keydown', event => {
    if ($('dialog').open || event.isComposing || !(event.ctrlKey || event.metaKey) ||
      event.altKey || !['KeyZ', 'KeyY'].includes(event.code) || event.target.matches('input:not([type=checkbox])')) return;
    event.preventDefault();
    const key = event.code === 'KeyZ' && !event.shiftKey ? 'undo' : 'redo';
    if (doc && !$(key).disabled) travel(key);
  });

  $('demo').onclick = $('example').onclick = () => read(null, true);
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
    await exclusive('Собираем и проверяем копию…', async () => {
      function validate() {
        if (source !== doc || doc.revision !== revision || selected.size) throw Error('Документ изменился. Повторите сохранение.');
      }
      const result = await saveDocx(copyName($('name').textContent), async () => {
        validate();
        exporting = new AbortController();
        controls();
        try { return (await command('export', {}, exporting.signal)).bytes; }
        finally { exporting = null; }
      }, validate);
      if (source === doc && doc.revision === revision) {
        if (result.verified) saved = revision;
        else requested = revision;
      }
      message('alert');
      editor.notify(result.message, result.verified ? 'success' : 'info');
    }).catch(showError);
    if (document.activeElement === document.body && !panel.hidden) $('save').focus({ preventScroll: true });
  };
  $('open').hidden = $('save').hidden = $('history').hidden = true;
  return () => {
    if (lock || $('dialog').open) return editor.notify('Завершите операцию DOCX.', 'warning');
    editor.openPanel('docx');
    $('file').click();
  };
}
