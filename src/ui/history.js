import { button, element } from '../library/components.js';
import { Conflict, InvalidRecord } from '../storage/database.js';
import { closedHistory, whileClosed, currentHistory, fileEntry, limit, readHistory, writeHistory } from './history-store.js';

export function installHistory(editor, recovery, choose, pageId = null) {
  const box = element('details', 'fw-history');
  const summary = element('summary'), status = element('span');
  const label = element('label'), toggle = element('input', 'fw-history-toggle');
  const save = button('Сохранить версию', 'fw-history-save');
  const clear = button('Очистить историю', 'fw-history-clear');
  const list = element('div');
  toggle.type = 'checkbox';
  label.append(toggle, ' Вести историю на этом устройстве');
  status.setAttribute('role', 'status');
  summary.append('История · ', status);
  const help = element('p', '', 'До ' + limit + ' последних записей в этом профиле. Версии сохраняются по кнопке. Для открытых файлов запоминаются только имя, тип и время. Файл нужно выбрать заново. Черновики сохраняются отдельно.');
  const archive = button('История закрытых окон', 'fw-history-archive');
  box.append(summary, label, help, save, clear);
  if (pageId !== null) {
    label.lastChild.textContent = ' Вести историю этого окна';
    help.textContent = 'До ' + limit + ' записей в этом окне. Версии сохраняются по кнопке. Для файлов сохраняются только имя, тип и время. Очистка касается только этого окна. Копии из закрытых окон доступны отдельно.';
    clear.textContent = 'Очистить историю окна';
    box.append(archive);
  }
  box.append(list);
  document.querySelector('#editorPanel .quick').append(box);

  let state, confirmation, suspended = false, channel;
  let queue = Promise.resolve(), pending = 0, generation = 0;
  const say = message => { status.textContent = message; };
  const cancel = () => {
    if (confirmation) confirmation.button.textContent = confirmation.label;
    confirmation = null;
  };
  function confirm(button, title, valid) {
    if (confirmation?.button === button && confirmation.valid()) {
      cancel();
      return true;
    }
    cancel();
    confirmation = {button, label:button.textContent, valid};
    button.textContent = title;
    return false;
  }
  function controls() {
    toggle.disabled = !!pending || !state || !!state.damaged;
    if (!pending) toggle.checked = !!state?.enabled && !suspended;
    save.disabled = toggle.disabled || !toggle.checked;
    clear.disabled = !!pending || !(state?.items.length || state?.damaged);
    box.dataset.ready = pending ? 'pending' : state ? 'yes' : 'no';
    list.inert = !!pending;
    archive.disabled = !!pending || !state;
  }
  function run(action) {
    pending++;
    controls();
    queue = queue.then(async () => {
      if (pageId !== null) await recovery.ready;
      return action();
    }).catch(error => {
      cancel();
      state = null;
      list.replaceChildren();
      say(error instanceof Conflict ? error.message :
        error instanceof InvalidRecord ? 'Не удалось проверить историю. Данные не изменены.' :
          'История недоступна. Закройте и раскройте список для повтора.');
    }).finally(() => {
      pending--;
      if (!box.open) state = null;
      controls();
    });
  }
  function render(next, message) {
    cancel();
    state = next;
    list.replaceChildren();
    if (next.damaged) return say('История повреждена. Её можно очистить.');
    say(message || (suspended ? 'Настройка не сохранена. Проверьте её повторно.' :
      next.enabled ? 'Записей — ' + next.items.length : 'Выключена'));
    if (!box.open) return;
    rows(next);
  }
  function rows(next, archived = false) {
    const active = state;
    if (archived && next.damaged) {
      const row = element('div', 'fw-history-row');
      const del = button('Удалить повреждённую историю', 'fw-history-damaged');
      row.append(element('span', '', next.pageId === null ? 'Повреждена прежняя общая история.' :
        'Повреждена история закрытого окна · ' + next.pageId.slice(0, 6)), del);
      list.append(row);
      del.onclick = () => {
        if (pending || state !== active || !list.contains(row) || !box.open) return;
        if (!confirm(del, 'Подтвердить удаление', () => state === active)) return;
        run(async () => {
          const discard = () => writeHistory(next, [], false);
          if (next.pageId === null) await discard();
          else await whileClosed(next.pageId, discard);
          render(active, 'Повреждённая история удалена.');
          summary.focus();
        });
      };
      return;
    }
    next.items.forEach((item, index) => {
      const row = element('div', 'fw-history-row');
      row.dataset.kind = item.kind;
      const isVersion = item.kind === 'version';
      const title = isVersion ? 'Версия · ' + item.value.format + ' · ' + item.value.source.slice(0, 60) :
        (item.kind === 'docx' ? 'DOCX · ' : 'Файл формулы · ') + item.name;
      const caption = new Date(item.time).toLocaleString() + ' · ' + title;
      const open = button(isVersion ? 'Открыть копию' : 'Выбрать заново', 'fw-history-open');
      const del = button('Забыть', 'fw-history-delete');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', caption);
      row.append(element('span', '', caption), open, del);
      list.append(row);
      open.onclick = () => {
        if (pending || state !== active || !list.contains(row) || !box.open) return;
        if (isVersion) return restore(item, open, next, archived);
        cancel();
        choose[item.kind]();
      };
      del.onclick = () => {
        if (pending || state !== active || !list.contains(row)) return;
        run(async () => {
          const items = next.items.filter((_, i) => i !== index);
          if (archived) {
            if (next.pageId === null) await writeHistory(next, items);
            else await whileClosed(next.pageId, () => writeHistory(next, items, false));
            render(active, 'Запись закрытого окна удалена.');
          } else await change(next, items, 'Запись удалена.');
          summary.focus();
        });
      };
    });
  }
  async function change(before, items, message, enabled = before.enabled) {
    const next = await writeHistory(before, items, enabled);
    try { channel?.postMessage('changed'); } catch { /* Revalidate on use. */ }
    render(next, message);
  }
  archive.onclick = () => {
    if (pending || !state || !pageId || !box.open) return;
    const token = generation, active = state;
    run(async () => {
      const snapshots = await closedHistory(pageId);
      // Earlier Word builds used the single history:1 slot in the
      // private editor origin. Never adopt its opt-in or write authority.
      const legacy = await readHistory();
      if (token !== generation || !box.open || state !== active) return;
      render(active);
      list.append(element('p', '', snapshots.length ?
        'Закрытые окна · открывается независимая копия' : 'Нет записей закрытых окон.'));
      for (const snapshot of snapshots) rows(snapshot, true);
      if (legacy.items.length || legacy.damaged) {
        list.append(element('p', '', 'Предыдущая версия надстройки · общая история'));
        rows(legacy, true);
      }
    });
  };
  function restore(item, open, before, archived) {
    if (recovery.blocked()) return say('Дождитесь завершения операции.');
    const valid = editor.checkpoint();
    if (!valid()) return say('Завершите ввод символа.');
    const draft = editor.getDraft();
    if ((draft.source || draft.context != null) && !confirm(open, 'Заменить текущий ввод', valid)) {
      return say('Подтвердите замену. Ctrl + Z вернёт прежний ввод.');
    }
    const token = generation;
    async function apply() {
      await currentHistory(before);
      if (token !== generation || !box.open || editor.getPanel() !== 'editor' ||
          document.querySelector('dialog[open]') || recovery.blocked() || !valid()) {
        return say('Открытие отменено. Проверьте ввод и выберите версию заново.');
      }
      recovery.recoverCopy(item.value);
      say('Открыта независимая копия.');
      box.open = false;
    }
    run(() => archived && before.pageId !== null ? whileClosed(before.pageId, apply) : apply());
  }
  save.onclick = () => {
    if (pending || suspended || !state?.enabled) return;
    if (!editor.checkpoint()()) return say('Завершите ввод символа.');
    const value = recovery.snapshot();
    if (!value.source) return say('Сначала введите формулу.');
    if (value.source.length > 65536) return say('Версия слишком длинная. Получите копию JSON в разделе «Черновики».');
    const before = state;
    run(() => change(before, [{kind:'version', time:Date.now(), value}, ...before.items], 'Версия сохранена.'));
  };
  clear.onclick = () => {
    if (pending || !state) return;
    const before = state;
    if (!confirm(clear, 'Подтвердить очистку', () => state === before)) {
      return say('Нажмите ещё раз, чтобы удалить версии и имена файлов.');
    }
    run(async () => {
      await change(before, [], 'История очищена. Черновики оставлены.');
      summary.focus();
    });
  };
  toggle.onchange = () => {
    const before = state, on = toggle.checked;
    suspended = true;
    run(async () => {
      try {
        await change(before, before.items, on ? 'Включена' : 'Выключена. Прежние записи оставлены.', on);
        suspended = false;
      } catch {
        state = null;
        list.replaceChildren();
        cancel();
        say('Настройка не сохранена. Запись приостановлена только в этом окне. Проверьте настройку повторно.');
      }
    });
  };
  function refresh() {
    generation++;
    cancel();
    if (box.open) run(async () => render(await readHistory(pageId)));
    else {
      state = null;
      list.replaceChildren();
      controls();
    }
  }
  if (pageId === '') {
    controls();
    say('Изоляция окна недоступна. История отключена.');
    return {remember() {}};
  }
  box.ontoggle = refresh;
  editor.onChange(cancel);
  editor.onBind(cancel);
  editor.onPanelChange(() => { generation++; cancel(); });
  try {
    if (pageId === null) channel = new BroadcastChannel('fw.history.1');
    else if (pageId) channel = new BroadcastChannel('fw.history.word.' + pageId);
    if (channel) channel.onmessage = refresh;
  } catch { /* Read and compare the stored snapshot even without notifications. */ }
  controls();
  say('Версии и файлы');
  function remember(kind, path) {
    if (suspended) return;
    const item = fileEntry(kind, path);
    if (!item.name || item.name.length > 255) return;
    run(async () => {
      const before = await readHistory(pageId);
      if (suspended || !before.enabled) return render(before);
      const others = before.items.filter(old => old.kind !== kind || old.name !== item.name);
      await change(before, [item, ...others], 'Имя файла сохранено.');
    });
  }
  return {remember};
}
