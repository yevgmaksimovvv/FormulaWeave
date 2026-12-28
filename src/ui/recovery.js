import { button, element } from '../library/components.js';
import { Conflict, InvalidRecord } from '../storage/database.js';
import { draftStore, enabled, enable, directoryEvent } from './draft-store.js';

export function installRecovery(editor, word, pageId) {
  const store = draftStore(word ? (pageId ?? '') : null);
  let listing = 0;
  const box = element('details', 'fw-recovery');
  const summary = element('summary'), status = element('span');
  const list = element('div'), toggle = element('input');
  const copy = button('Получить копию JSON', 'fw-draft-copy');
  const manual = element('textarea', 'fw-draft-json');
  manual.readOnly = true;
  manual.hidden = true;
  manual.setAttribute('aria-label', 'Локальная копия черновика');
  const label = element('label');
  toggle.type = 'checkbox';
  label.append(toggle, ' Сохранять ввод на этом устройстве');
  // A routine autosave must not interrupt a more important input error.
  const notice = element('span','sr-only');
  notice.setAttribute('role','status');
  notice.setAttribute('aria-atomic','true');
  summary.append('Черновики · ', status);
  const help = element('p', '', 'В списке указаны время начала и метка. Восстановление открывает независимую копию без связи с документом.');
  box.append(summary, label, help, copy, manual, list);
  document.querySelector('#editorPanel .quick').append(notice, box);

  let current, context = null, busy = false, recovering = false, epoch = 0;
  let writing = false, consent = null, probing = false, generation = 0, queued = null;
  const say = (s, automatic=false) => {
    if (status.textContent !== s) status.textContent = s;
    if (notice.textContent !== (automatic ? '' : s)) notice.textContent = automatic ? '' : s;
  };
  function fail(error) {
    say(error instanceof Conflict ? error.message :
      error instanceof InvalidRecord || error instanceof SyntaxError ?
        'Повреждённая запись. Другие черновики доступны.' :
        'Сохранение недоступно. Получите копию.');
  }
  function snapshot(draft = editor.getDraft()) {
    const a = editor.getAppearance();
    const { source, format } = a?.base ?? draft;
    return { source, format, variant:a?.variant ?? null, color:a?.color?.toUpperCase() ?? null };
  }
  function detach() {
    queued = null;
    current?.stop();
    current = null;
    consent = null;
    epoch++;
  }
  function block(error) {
    if (error instanceof Conflict) {
      detach();
      say('Запись удалена или изменилась. Следующая правка создаст новый черновик.');
    } else {
      generation++;
      probing = writing = false;
      toggle.checked = false;
      detach();
      fail(error);
    }
  }
  const inFlight = () => word && document.getElementById('word-selection')?.disabled;
  function recoverCopy(value) {
    recovering = true;
    try {
      word?.invalidate();
      editor.recover(value);
      detach();
      context = null;
      manual.hidden = true;
      manual.value = '';
    } finally { recovering = false; }
  }
  function outdated() {
    refresh();
    say('Черновик изменился. Проверьте обновлённый список.');
    summary.focus();
  }
  async function restore(k, open, same, read) {
    if (busy) return;
    try { if (!same()) return outdated(); }
    catch (error) { fail(error); return; }
    if (inFlight()) return say('Дождитесь ответа Word.');
    const valid = editor.checkpoint();
    if (!valid()) return say('Завершите ввод символа.');
    if (editor.getDraft().source && !(consent?.k === k && consent.valid())) {
      consent = { k, valid };
      open.textContent = 'Заменить текущий ввод';
      say('Для замены текущего ввода нажмите ещё раз. Правку можно отменить.');
      return;
    }
    busy = true;
    try {
      const result = await read();
      if (!same()) return outdated();
      if (!valid() || !result.current() || editor.getPanel() !== 'editor' || inFlight()) {
        say('Ввод изменился. Выберите черновик заново.');
        return;
      }
      recoverCopy(result.value);
      say(result.pending ? 'Восстановлен незавершённый снимок. Проверьте ввод.' : 'Открыта независимая копия.');
      box.open = false;
    } catch (error) { fail(error); }
    finally { busy = false; }
  }
  async function refresh() {
    const version = ++listing;
    consent = null;
    list.replaceChildren();
    let entries;
    try { entries = await store.records(); }
    catch (error) {
      if (version === listing && box.open) fail(error);
      return;
    }
    if (version !== listing || !box.open) return;
    for (const { k, label, damaged, same, read, erase } of entries) {
      const row = element('div', 'fw-draft-row');
      const open = button('Восстановить', 'fw-draft-open');
      const del = button('Удалить', 'fw-draft-delete');
      const title = element('span', '', label + (damaged ? ' · Повреждённая запись' : ''));
      open.disabled = damaged;
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', label);
      row.append(title, open, del);
      list.append(row);
      open.onclick = () => restore(k, open, same, read);
      del.onclick = async () => {
        if (busy) return;
        busy = true;
        try {
          if (!same()) return outdated();
          const deletion = erase();
          if (current?.k === k) detach();
          await deletion;
          refresh();
          say('Удалено. Текст в редакторе оставлен.');
          summary.focus();
        } catch (error) {
          if (error instanceof Conflict) outdated();
          else say('Удаление не подтверждено. Проверьте список.');
        }
        finally { busy = false; }
      };
    }
  }
  function changed(draft) {
    if (recovering) return;
    consent = null;
    manual.hidden = true;
    manual.value = '';
    if (context !== draft.context) {
      detach();
      context = draft.context;
      // Opening the current host selection is not an edit.
      if (context != null) return;
    }
    try {
      if (current?.removed) detach();
      if (!toggle.checked || !enabled()) return;
      if (probing) { queued = draft; return; }
      if (!writing) return;
      const value = snapshot(draft);
      const id = ++epoch;
      if (value.source === '') {
        if (!current?.started) return;
        const previous = current;
        detach();
        const token = epoch;
        previous.erase().then(() => {
          if (token === epoch) { say('Очищено'); if (box.open) refresh(); }
        }).catch(error => { if (token === epoch) fail(error); });
        return;
      }
      current ??= store.writer(context?.startsWith('docx-') ? 'docx' : word ? 'word' : 'web');
      say('Сохраняем…',true);
      current.save(value).then(saved => {
        if (id === epoch && saved) {
          say('Сохранено локально',true);
          if (box.open) refresh();
        }
      }).catch(error => { if (id === epoch) block(error); });
    } catch (error) { block(error); }
  }
  copy.onclick = () => {
    const valid = editor.checkpoint();
    if (!valid()) return say('Завершите ввод символа.');
    manual.value = JSON.stringify({ version:1, ...snapshot() }, null, 2);
    manual.hidden = false;
    manual.focus();
    manual.select();
    say('Скопируйте выделенный текст в отдельный файл.');
  };
  function checkStorage() {
    const version = ++generation;
    probing = true;
    box.dataset.ready = 'pending';
    say('Проверяем хранилище. Ввод пока не сохранён.');
    store.probe().then(count => {
      if (version !== generation || !toggle.checked) return;
      probing = false;
      writing = true;
      box.dataset.ready = 'yes';
      const last = queued;
      queued = null;
      say(count ? 'Доступно ' + count : 'На этом устройстве');
      if (last && last.revision === editor.getDraft().revision) changed(last);
    }).catch(error => {
      if (version !== generation) return;
      box.dataset.ready = 'no';
      block(error);
    });
  }
  toggle.onchange = () => {
    detach();
    generation++;
    probing = writing = false;
    try {
      enable(toggle.checked);
      say(toggle.checked ? 'Включено для следующих правок' : 'Выключено. Прежние записи оставлены.');
      if (toggle.checked) checkStorage();
    } catch (error) { block(error); }
  };
  box.ontoggle = () => {
    if (box.open) { try { refresh(); } catch (error) { fail(error); } }
    else { listing++; list.replaceChildren(); consent = null; manual.hidden = true; manual.value = ''; }
  };
  window.addEventListener('beforeunload', event => {
    if (probing && queued?.source) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  window.addEventListener('storage', event => {
    if (!directoryEvent(event)) return;
    if (word && event.newValue === '1' && event.key !== 'fw.draft1.off') return;
    try {
      if (!enabled()) {
        generation++;
        toggle.checked = probing = writing = false;
        detach();
        say('Выключено');
      } else if (current?.removed) {
        detach();
        say('Черновик удалён в другом окне. Текст остался в редакторе.');
      }
      if (box.open) refresh();
    } catch (error) { block(error); }
  });
  // A successful insertion binds a previously detached draft without
  // delivering a text edit. The next actual keystroke must be persisted.
  editor.onBind(next => { detach(); context = next; });
  editor.onChange(changed);
  try {
    toggle.checked = enabled();
    if (toggle.checked) checkStorage();
    else say('Выключено');
    store.resumeDeletes().catch(() => say('Очистка данных ещё не подтверждена.'));
  } catch (error) { block(error); }
  return { snapshot, recoverCopy, ready:store.ready, blocked:() => busy || inFlight() };
}
