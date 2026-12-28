import * as docx from '../docx/index.js';
import { formulaCount } from '../docx/vocabulary.js';
import { title } from '../docx/results.js';
import { wordWebView } from '../word/client.js';
import { createWordTools } from './index.js';
import { createToolsTransport } from './transport.js';
import { showSkips } from '../ui/formula-navigator.js';
import { makeView } from './view.js';
import { setupSearch } from './search.js';
import { setupNumbers } from './numbers.js';

const interrupted = 'Результат не подтверждён. Проверьте документ и историю отмены Word. ' +
  'Нажимайте Ctrl+Z в Word, только если верхняя команда в списке — эта правка FormulaWeave.';
const undo = 'В Word Ctrl+Z отменит всю правку. Ctrl+Y повторит её.';

export function installWordTools(editor, word) {
  const webview = wordWebView();
  if (!webview || !word) return null;
  const view = makeView(editor);
  const { panel, $, message } = view;
  const active = () => !closed && !panel.hidden && editor.getPanel() === panel.id && !document.hidden;
  let closed = false, shown = false, busy = '', checking = false, revision = 0, mode = 'search';
  let scan = null, file = '', uncertain = false;
  const transport = createToolsTransport({ webview, active, onInvalidate: moved => { if (shown || moved) invalidate(false); } });
  const tools = createWordTools(transport.request, docx);
  const handlers = { go, commit, preparing, fail };
  const search = setupSearch(view, tools, handlers);
  const numbers = setupNumbers(view, tools, handlers);

  function preparing(value) {
    checking = value;
    $('refresh').disabled = !!busy;
    // Keep the tab order stable if the debounce timer fires after Tab.
    // Both refresh() and commit() reject every action while checking.
    for (const button of panel.querySelectorAll('#wt-refresh,#wt-number,#wt-update,#wt-link,.wt-jump')) {
      if (checking) button.setAttribute('aria-disabled', 'true');
      else button.removeAttribute('aria-disabled');
    }
  }

  function clear(resetFilters = false) {
    scan = null;
    search.clear(resetFilters);
    numbers.clear();
    if (resetFilters) file = '';
    for (const id of ['name', 'stats', 'outcome', 'failure', 'advice']) $(id).replaceChildren();
    $('skips').querySelector('ul').replaceChildren();
    $('skips').querySelector('summary').replaceChildren();
    $('work').hidden = true;
    $('state').hidden = true;
  }

  // The committed controls and tickets are removed before a result can
  // receive focus. Enter or a second tap cannot repeat the previous write.
  function state(text, { error = false, detail = '', focus = false } = {}) {
    $('work').hidden = true;
    $('state').hidden = false;
    $('state').className = error ? 'wt-error' : busy ? '' : 'wt-success';
    message('outcome', error ? '' : text);
    message('failure', error ? text : '');
    message('advice', detail);
    const next = $('next');
    next.hidden = !!busy;
    next.textContent = error ? 'Обновить' : 'Обновить список';
    $('refresh').disabled = !!busy || checking;
    if (focus && active() && !busy) {
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
  }

  function fail(error) {
    busy = '';
    currentReset();
    if (active()) state(error.message, { error: true, focus: true });
  }
  function currentReset() {
    revision++;
    tools.reset();
    clear();
    preparing(false);
  }

  function invalidate(leaving) {
    uncertain ||= busy === 'write';
    revision++;
    busy = '';
    tools.reset();
    if (leaving) transport.reset();
    clear(true);
    preparing(false);
    if (active()) {
      state(uncertain ? interrupted : 'Выделение Word могло измениться. Обновите список для активного документа.',
        { error: true });
    }
  }

  async function refresh(explicit) {
    if (!active() || busy || checking) return;
    const round = ++revision;
    if (explicit) word.invalidate();
    uncertain = false;
    busy = 'read';
    clear();
    state('Читаем формулы в Word…');
    try {
      const data = await tools.refresh({ explicit });
      if (revision !== round || !active()) return;
      if (file && file !== data.name) clear(true);
      file = data.name;
      scan = data;
      $('name').textContent = scan.name;
      $('stats').textContent = 'Основной текст · ' + formulaCount(scan.items.length);
      const missing = scan.items.filter(item => !item.omml);
      $('skips').toggleAttribute('data-fields-only', !missing.length && !scan.pictures && !scan.embedded);
      showSkips($('skips'), { field: scan.fields, picture: scan.pictures, ole: scan.embedded },
        { missing, sections: scan.sections });
      search.load(data);
      numbers.load(data);
      $('state').hidden = true;
      $('work').hidden = false;
      busy = '';
      preparing(false);
      if (explicit) $(mode + '-tab').focus();
    } catch (error) {
      if (revision === round) fail(error);
    }
  }

  async function commit(run, summary, move = false) {
    if (!scan || busy || checking || !active()) return;
    const round = ++revision;
    busy = move ? 'goto' : 'write';
    word.invalidate();
    const writing = run();
    clear();
    state(move ? 'Выделяем формулу в Word…' : 'Word применяет изменения…');
    try {
      const result = await writing;
      if (revision !== round || !active()) return;
      busy = '';
      state(summary(result), { focus: true, detail: file + '. ' + (move ?
        'Для правки откройте «Редактор» и нажмите «Получить из Word».' :
        result.changed === false ? 'Пересчёт не требуется.' : undo) });
    } catch (error) {
      if (revision === round) fail(error);
    }
  }
  function go(item) {
    commit(() => tools.goto(item), () => title(item) + ' выделена в Word', true);
  }

  function tab(name) {
    mode = name;
    for (const id of ['search', 'numbers']) {
      const button = $(id + '-tab');
      $(id).hidden = id !== mode;
      button.setAttribute('aria-selected', String(id === mode));
      button.tabIndex = id === mode ? 0 : -1;
    }
    $('undo').textContent = mode === 'search' ? 'Отменить всю группу' : 'Отменить последнее действие';
    $(mode + '-tab').focus();
  }
  for (const id of ['search', 'numbers']) {
    const button = $(id + '-tab');
    button.onclick = () => tab(id);
    button.onkeydown = event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      tab(event.key === 'Home' ? 'search' : event.key === 'End' ? 'numbers' : mode === 'search' ? 'numbers' : 'search');
    };
  }
  $('refresh').onclick = $('next').onclick = () => refresh(true);

  function show() {
    const visible = !panel.hidden && editor.getPanel() === panel.id;
    if (visible === shown) return;
    shown = visible;
    if (!active()) return invalidate(true);
    if (uncertain) state(interrupted, { error: true });
    else refresh(false);
  }
  // Move the existing action so the visual and keyboard orders agree.
  // At high zoom a reader reaches each comparison before the write button.
  const narrow = matchMedia('(max-width:699px)');
  function placeApply() {
    const action = $('submit');
    const destination = narrow.matches ? $('rows').parentElement : $('count').parentElement;
    if (action.parentElement === destination) return;
    const restore = document.activeElement === $('apply');
    destination.append(action);
    if (restore) $('apply').focus();
  }
  narrow.addEventListener('change', placeApply);
  placeApply();

  // A genuinely long equation needs a keyboard stop. Short fractions
  // should take neither a scrollbar nor an extra Tab.
  let frame;
  function fit() {
    if (frame || !active()) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      for (const math of panel.querySelectorAll('.dw-math')) {
        const over = math.clientWidth && (math.scrollWidth > math.clientWidth + 1 ||
          math.scrollHeight > math.clientHeight + 1);
        if (over) math.tabIndex = 0;
        else math.removeAttribute('tabindex');
      }
    });
  }
  const layout = new ResizeObserver(fit);
  layout.observe(panel);
  const formulae = new MutationObserver(fit);
  formulae.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  const stopWatching = editor.onPanelChange(show);
  const pageVisibility = () => {
    if (!shown) return;
    if (document.hidden) invalidate(true);
    else state(uncertain ? interrupted : 'Обновите список для активного документа Word.', { error: true });
  };
  document.addEventListener('visibilitychange', pageVisibility);
  function dispose() {
    if (closed) return;
    closed = true;
    revision++;
    stopWatching();
    layout.disconnect();
    narrow.removeEventListener('change', placeApply);
    formulae.disconnect();
    cancelAnimationFrame(frame);
    document.removeEventListener('visibilitychange', pageVisibility);
    tools.reset();
    transport.dispose();
    clear(true);
  }
  window.addEventListener('pagehide', dispose, { once: true });
  return Object.freeze({ dispose });
}
