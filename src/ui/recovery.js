import { button, element } from '../library/components.js';
import { Conflict, InvalidRecord } from '../storage/database.js';
import { records, enabled, enable, probe, writer, read, erase, resumeDeletes, directoryEvent } from './draft-store.js';

export function installRecovery(editor, word) {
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
  status.setAttribute('role', 'status');
  summary.append('Черновики · ', status);
  const help = element('p', '', 'В списке указаны время начала и метка. Восстановление открывает независимую копию без связи с документом.');
  box.append(summary, label, help, copy, manual, list);
  document.querySelector('#editorPanel .quick').append(box);

  let current, context = null, busy = false, recovering = false, epoch = 0;
  let writing = false, consent = null;
  const say = s => { if (status.textContent !== s) status.textContent = s; };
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
      writing = false;
      toggle.checked = false;
      detach();
      fail(error);
    }
  }
  const inFlight = () => word && document.getElementById('word-selection')?.disabled;
  async function restore(k, open) {
    if (busy) return;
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
      const result = await read(k);
      if (!valid() || !result.current() || editor.getPanel() !== 'editor' || inFlight()) {
        say('Ввод изменился. Выберите черновик заново.');
        return;
      }
      recovering = true;
      word?.invalidate();
      editor.recover(result.value);
      detach();
      context = null;
      say(result.pending ? 'Восстановлен незавершённый снимок. Проверьте ввод.' : 'Открыта независимая копия.');
      box.open = false;
    } catch (error) { fail(error); }
    finally { busy = recovering = false; }
  }
  function refresh() {
    consent = null;
    list.replaceChildren();
    for (const { k, label, damaged } of records()) {
      const row = element('div', 'fw-draft-row');
      const open = button('Восстановить', 'fw-draft-open');
      const del = button('Удалить', 'fw-draft-delete');
      const title = element('span', '', label + (damaged ? ' · Повреждённая запись' : ''));
      open.disabled = damaged;
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', label);
      row.append(title, open, del);
      list.append(row);
      open.onclick = () => restore(k, open);
      del.onclick = async () => {
        if (busy) return;
        busy = true;
        if (current?.k === k) detach();
        try {
          await erase(k);
          refresh();
          say('Удалено. Текст в редакторе оставлен.');
          summary.focus();
        } catch { say('Удаление не подтверждено. Проверьте список.'); }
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
    const value = snapshot(draft);
    const id = ++epoch;
    try {
      if (!writing || !toggle.checked || !enabled()) return;
      if (value.source === '') {
        const key = current?.started && current.k;
        if (!key) return;
        detach();
        const token = epoch;
        erase(key).then(() => {
          if (token === epoch) { say('Очищено'); if (box.open) refresh(); }
        }).catch(error => { if (token === epoch) fail(error); });
        return;
      }
      current ??= writer(context?.startsWith('docx-') ? 'docx' : word ? 'word' : 'web');
      say('Сохраняем…');
      current.save(value).then(saved => {
        if (id === epoch && saved) {
          say('Сохранено локально');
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
    writing = true;
    probe().catch(error => { if (writing) block(error); });
  }
  toggle.onchange = () => {
    detach();
    writing = false;
    try {
      enable(toggle.checked);
      say(toggle.checked ? 'Включено для следующих правок' : 'Выключено. Прежние записи оставлены.');
      if (toggle.checked) checkStorage();
    } catch (error) { block(error); }
  };
  box.ontoggle = () => {
    if (box.open) { try { refresh(); } catch (error) { fail(error); } }
    else { consent = null; manual.hidden = true; manual.value = ''; }
  };
  window.addEventListener('storage', event => {
    if (!directoryEvent(event)) return;
    try {
      if (!enabled()) { toggle.checked = writing = false; detach(); say('Выключено'); }
      if (box.open) refresh();
    } catch (error) { block(error); }
  });
  editor.onChange(changed);
  try {
    toggle.checked = enabled();
    const n = records().length;
    say(n ? 'Доступно ' + n : toggle.checked ? 'На этом устройстве' : 'Выключено');
    if (toggle.checked) checkStorage();
    resumeDeletes().catch(() => say('Очистка данных ещё не подтверждена.'));
  } catch (error) { block(error); }
}
