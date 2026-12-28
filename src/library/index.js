import {makeDraft} from '../ui/model.js';
import {addItem, planMerge, readBackup, replaceItem, searchLibrary} from './catalog.js';
import {createStore} from './storage.js';
import {createFormatting} from './format.js';
import {installToolbar} from './toolbar.js';
import {button, element, glyph, labelButton, preview} from './components.js';
import {createDialog, details, nameField, savedFormula} from './dialog.js';
import {chooseBackup, exportBackup, wordProfile} from './backup.js';

const pageSize = 12;
const note = text => element('p', 'fw-muted', text);
const caution = text => element('p', 'fw-caution', text);

function layout(panel, profile) {
  const title = element('div', 'titlebar');
  const transfer = element('div', 'fw-transfer');
  const upload = button('Перенести библиотеку', '', 'upload');
  const download = button('Создать резервную копию', '', 'download');
  upload.title = 'Выбрать резервную копию для объединения с этой библиотекой';
  upload.setAttribute('aria-haspopup', 'dialog');
  transfer.append(upload, download);
  const heading = element('div');
  heading.append(element('h1', '', 'Библиотека'), element('p', 'fw-profile', profile));
  title.append(heading, transfer);

  const paper = element('section', 'paper fw-paper');
  paper.setAttribute('aria-label', 'Мои формулы');
  const tools = element('div', 'fw-search');
  const box = element('label', 'fw-query');
  const query = element('input');
  query.type = 'search';
  query.setAttribute('aria-label', 'Поиск по названию или исходной записи');
  query.placeholder = 'Название или исходная запись';
  query.autocomplete = 'off';
  query.spellcheck = false;
  box.append(glyph('search'), query);
  const save = button('В библиотеку', 'primary', 'bookmark');
  save.setAttribute('aria-haspopup', 'dialog');
  tools.append(box, save);

  const info = element('div', 'fw-info');
  const message = element('p');
  message.setAttribute('role', 'status');
  const reload = button('Обновить список');
  info.append(message, reload);
  const undo = element('div', 'fw-deleted');
  const removed = element('p');
  removed.setAttribute('role', 'status');
  const restore = button('Вернуть', '', 'undo');
  undo.append(removed, restore);
  const count = element('p', 'fw-count');
  count.setAttribute('role', 'status');
  const list = element('ul', 'fw-items');
  const empty = element('div', 'fw-empty');
  const pages = element('div', 'fw-pages');
  const back = button('Назад');
  const number = element('span', 'fw-muted');
  const forward = button('Дальше');
  pages.append(back, number, forward);
  paper.append(tools, info, undo, count, list, empty, pages);
  panel.append(title, paper);
  return {query, upload, download, save, info, message, reload, undo, removed,
    restore, count, list, empty, pages, back, number, forward};
}

function assertDraft(editor, expected) {
  const current = editor.getDraft();
  if (current.revision !== expected.revision || current.context !== expected.context) {
    throw new Error('Формула изменилась. Закройте окно и проверьте новую запись в редакторе.');
  }
}

export function installLibrary(editor) {
  const panel = editor.addPanel({id:'library', label:'Библиотека'});
  const profile = wordProfile() ? 'Профиль надстройки Word' : 'Профиль браузера';
  const ui = layout(panel, profile);
  const format = createFormatting(editor, makeDraft);
  // Only immutable records from the fully accepted snapshot can hit this
  // preview cache. Never retain all 200 parsed drafts or their source data.
  const firstPage = new WeakMap();
  const insertItems = new WeakMap();
  // Loading and validating the snapshot never depends on panel visibility.
  // Build the hidden first page's MathML only when the reader opens it.
  let pendingPreviews = [];
  editor.onPanelChange(id => {
    if (id !== 'library' || !pendingPreviews.length) return;
    const pending = pendingPreviews;
    pendingPreviews = [];
    for (const { marker, item } of pending) {
      if (ui.list.contains(marker)) marker.replaceWith(preview(firstPage.get(item) ?? format.read(item).draft.tree));
    }
  });
  const store = createStore((item, index) => {
    const {draft} = format.read(item);
    if (index < pageSize) firstPage.set(item, draft.tree);
  });
  const dialog = createDialog();
  const toolbar = installToolbar(editor, format, saveDraft);
  const deletions = [];
  let page = 0;
  let busy = '';
  let draftReady = editor.getDraft().ready;

  function report(error) { editor.notify(error.message, 'error'); }

  function startEditing() {
    editor.openPanel();
    editor.focus();
  }

  function syncSave() {
    const blocked = busy || ['loading','stale'].includes(store.state.mode);
    ui.save.disabled = toolbar.save.disabled = !!blocked || !draftReady;
    toolbar.save.title = busy || (blocked ? 'Обновите список в библиотеке.' : 'Сохранить в библиотеке');
  }

  function syncControls() {
    const {mode, items, message} = store.state;
    const locked = !!busy || mode === 'loading' || mode === 'stale';
    syncSave();
    ui.upload.disabled = locked;
    ui.download.disabled = !items.length || !!busy;
    ui.info.classList.toggle('fw-caution', !busy && (mode === 'memory' || mode === 'stale'));
    ui.message.textContent = busy || message;
    ui.reload.hidden = mode !== 'stale';
    ui.reload.disabled = !!busy;
    ui.restore.disabled = locked;
    ui.list.setAttribute('aria-busy', String(!!busy));
    for (const action of ui.list.querySelectorAll('.fw-more')) action.disabled = locked;
    return locked;
  }

  function render() {
    const focused = document.activeElement;
    const replacingFocus = ui.list.contains(focused);
    const previous = insertItems.get(focused);
    let nextFocus = ui.query;
    const {mode, items} = store.state;
    const locked = syncControls();
    ui.undo.hidden = !deletions.length;
    ui.removed.textContent = deletions.length ? 'Удалено «' + deletions.at(-1).item.name + '»' : '';
    const found = searchLibrary(items, ui.query.value);
    const total = Math.ceil(found.length / pageSize);
    page = Math.max(0, Math.min(page, total - 1));
    ui.pages.hidden = total < 2;
    ui.back.disabled = !page;
    ui.forward.disabled = page + 1 >= total;
    ui.number.textContent = 'Страница ' + (page + 1) + ' из ' + total;
    const awaiting = mode === 'loading' || mode === 'stale';
    ui.count.textContent = awaiting ? '' : ui.query.value.trim() ? 'Найдено ' + found.length + ' из ' + items.length :
      items.length ? 'Мои формулы · ' + items.length : '';
    ui.empty.hidden = !!found.length || awaiting;
    if (!ui.empty.hidden) {
      if (items.length) {
        const clear = button('Очистить поиск');
        clear.onclick = () => {ui.query.value = ''; render(); ui.query.focus();};
        ui.empty.replaceChildren(element('h2', '', 'Совпадений нет'), clear);
      } else {
        const open = button('К редактору');
        open.onclick = startEditing;
        ui.empty.replaceChildren(glyph('bookmark'), element('h2', '', 'Здесь будут ваши формулы'),
          note('Введите формулу в редакторе, нажмите «В библиотеку» и дайте ей название.'), open);
      }
    }
    const pending = [];
    const rows = found.slice(page * pageSize, (page + 1) * pageSize).map(item => {
      const row = element('li', 'fw-item');
      const name = element('h2', '', item.name);
      const insert = button('Вставить копию', 'fw-insert');
      insert.title = 'Открыть копию в редакторе. Предыдущую формулу вернёт Ctrl + Z.';
      insert.setAttribute('aria-label', 'Вставить копию «' + item.name + '»');
      insert.onclick = () => openCopy(item);
      insertItems.set(insert, item);
      // Do not hand the next Enter press to a different or changed template.
      if (previous && previous.name === item.name && previous.source === item.source &&
          previous.format === item.format && previous.color === item.color &&
          previous.variant === item.variant && previous.review === item.review) nextFocus = insert;
      const more = labelButton(button('', 'fw-more', 'more'), 'Действия с записью «' + item.name + '»');
      more.setAttribute('aria-haspopup', 'dialog');
      more.onclick = () => actions(item);
      more.disabled = locked;
      const marker = panel.hidden ? document.createComment('preview') : null;
      if (marker) pending.push({ marker, item });
      row.append(name, marker ?? preview(firstPage.get(item) ?? format.read(item).draft.tree), insert, more);
      return row;
    });
    pendingPreviews = pending;
    ui.list.replaceChildren(...rows);
    if (replacingFocus && !panel.hidden && !dialog.open && document.activeElement === document.body) {
      nextFocus.focus();
    }
  }

  function requireWritable() {
    if (busy || ['loading', 'stale'].includes(store.state.mode)) {
      throw new Error('Откройте библиотеку и проверьте состояние списка.');
    }
  }

  async function commit(expected, next, message, onChange) {
    requireWritable();
    busy = 'Сохраняем библиотеку…';
    try {
      const {mode, message:status} = await store.commit(expected, next);
      onChange?.();
      ui.query.value = '';
      page = 0;
      if (mode === 'memory') editor.notify(status, 'warning');
      else editor.notify(message, 'success');
    } finally {
      busy = '';
      render();
    }
  }

  function saveDraft() {
    try {
      requireWritable();
      const before = store.state;
      const snapshot = editor.getDraft();
      const data = format.capture(snapshot);
      const name = nameField();
      const content = [note(profile), preview(snapshot.tree), name.label, details(data)];
      if (snapshot.context != null || ['omml','mathml'].includes(data.format)) {
        content.push(note('В библиотеке останется исходная запись этой формулы. Связь с документом не сохраняется.'));
      }
      if (before.mode === 'memory') content.push(caution(before.message));
      dialog.show({
        label:'Сохранить в библиотеке', content, focus:name.input, action:'В библиотеку',
        submit:() => {
          assertDraft(editor, snapshot);
          return commit(before, addItem(before.items, {name:name.value(), ...data}), 'Формула добавлена в библиотеку.');
        },
      });
    } catch (error) { report(error); }
  }

  function openCopy(item) {
    const before = editor.getDraft();
    function insert() {
      assertDraft(editor, before);
      format.insert(item);
      toolbar.refresh();
    }
    const finish = () => {
      startEditing();
      editor.notify('Копия открыта в редакторе. Ctrl + Z вернёт предыдущую запись.', 'success');
    };
    if (before.context !== null || !before.ready && before.source) {
      dialog.show({
        label:'Открыть отдельную копию?',
        content:[element('p', '', item.name), preview(format.read(item).draft.tree),
          caution(before.context !== null ?
            'Копия заменит черновик в редакторе и не будет связана с документом. Сам документ останется без изменений.' :
            'Копия заменит незавершённую запись в редакторе.'), note('Ctrl + Z вернёт предыдущий черновик.')],
        action:'Открыть копию', submit:insert, after:finish,
      });
    } else {
      try { insert(); finish(); }
      catch (error) { report(error); }
    }
  }

  function actions(item) {
    const before = store.state;
    const rename = button('Переименовать');
    const update = button('Обновить из редактора');
    const remove = button('Удалить', 'fw-remove');
    const group = element('div', 'fw-record-actions');
    group.append(rename, update, remove);
    const ready = editor.getDraft().ready;
    update.disabled = !ready;
    const content = [savedFormula(item, format.read(item)), group];
    if (!ready) content.push(note('Для обновления сначала заполните формулу в редакторе.'));
    dialog.show({label:item.name, content, focus:rename});

    rename.onclick = () => {
      const name = nameField(item.name);
      dialog.show({
        label:'Переименовать формулу', content:[name.label], focus:name.input, action:'Переименовать',
        submit:() => commit(before, replaceItem(before.items, item, {...item, name:name.value()}), 'Название изменено.'),
        after:() => ui.query.focus(),
      });
      name.input.select();
    };
    update.onclick = () => {
      try {
        const draft = editor.getDraft();
        const data = format.capture(draft);
        const replacement = {name:item.name, ...data};
        dialog.show({
          label:'Обновить «' + item.name + '»?',
          content:[note('В библиотеке'), savedFormula(item, format.read(item)), note('После обновления'),
            savedFormula(replacement, format.read(replacement)), caution('Новая запись заменит сохранённую формулу.')],
          action:'Обновить формулу',
          submit:() => {
            assertDraft(editor, draft);
            return commit(before, replaceItem(before.items, item, replacement), 'Формула в библиотеке обновлена.');
          },
          after:() => ui.query.focus(),
        });
      } catch (error) {
        dialog.show({label:'Не удалось обновить формулу', content:[caution(error.message)]});
      }
    };
    remove.onclick = () => dialog.show({
      label:'Удалить «' + item.name + '»?',
      content:[note('До закрытия окна можно вернуть 20 последних удалённых записей. Черновик в редакторе останется на месте.')],
      action:'Удалить',
      submit:() => commit(before, before.items.filter(record => record !== item), 'Формула удалена.', () => {
        deletions.push({item, index:before.items.indexOf(item)});
        if (deletions.length > 20) deletions.shift();
      }),
      after:() => ui.restore.focus(),
    });
  }

  async function importFile() {
    const openDialog = () => document.querySelector('dialog[open]');
    if (editor.getPanel() !== 'library' || busy || openDialog()) return;
    const controller = new AbortController();
    const {signal} = controller;
    const fromButton = document.activeElement === ui.upload;
    function canFinish() {
      if (signal.aborted || panel.hidden || editor.getPanel() !== 'library') return false;
      if (!openDialog()) return true;
      // Leave the active modal and its keyboard focus alone. Keep the outcome
      // in the library so it is still available when that modal closes.
      ui.message.textContent = store.state.message + ' Импорт отменён. Для повтора выберите файл заново.';
      return false;
    }
    async function readSelected() {
      const file = await chooseBackup(signal);
      if (signal.aborted || !file) return;
      busy = 'Проверяем файл библиотеки…';
      syncControls();
      return readBackup(file, format.read, signal);
    }
    try {
      requireWritable();
      const before = store.state;
      // Do not open a late confirmation over a different workspace, even if
      // the user has since returned to the library.
      const navigation = new MutationObserver(() => controller.abort());
      navigation.observe(panel, {attributes:true, attributeFilter:['hidden']});
      busy = 'Открываем файл библиотеки…';
      syncControls();
      let incoming;
      try {
        // The native picker, getFile and arrayBuffer may all finish after
        // cancellation. Only this race owns the lock and can release it.
        const cancelled = new Promise(resolve => signal.addEventListener('abort', () => resolve(null), {once:true}));
        incoming = await Promise.race([readSelected(), cancelled]);
      } finally {
        navigation.disconnect();
        busy = '';
        syncControls();
        if (!signal.aborted && fromButton && !panel.hidden && !openDialog() && document.activeElement === document.body) {
          ui.upload.focus({preventScroll:true});
        }
      }
      if (!incoming || !canFinish()) return;
      if (before !== store.state) {
        throw new Error('Откройте библиотеку и выберите файл ещё раз.');
      }
      const {next, additions, skipped} = planMerge(before.items, incoming);
      const conflicts = additions.filter(change => change.renamedFrom).length;
      const counts = 'В файле — ' + incoming.length + '. Добавится — ' + additions.length +
        '. Совпадений — ' + skipped + '. Конфликтов имён — ' + conflicts + '.';
      if (!additions.length) {
        return editor.notify((incoming.length ? 'Все формулы уже есть в библиотеке. ' : 'Файл не содержит формул. ') + counts);
      }
      const list = element('ul', 'fw-import');
      for (const {item, renamedFrom} of additions) {
        const row = element('li');
        row.append(element('strong', '', item.name));
        if (renamedFrom) row.append(note('Имя «' + renamedFrom + '» занято. Добавим копию под новым именем.'));
        row.append(details(item));
        list.append(row);
      }
      const content = [note(profile), element('p', 'fw-merge-counts', counts),
        note('Текущие записи сохранятся. Совпадения пропустим.' +
          (conflicts ? ' При конфликте оставим обе версии.' : '')), list];
      if (before.mode === 'memory') content.push(caution(before.message));
      dialog.show({
        label:'Перенести библиотеку?', content, action:'Объединить',
        submit:() => commit(before, next, 'Формулы добавлены в библиотеку.'),
        after:() => ui.query.focus(),
      });
    } catch (error) { if (canFinish()) report(error); }
  }

  ui.restore.onclick = async () => {
    try {
      const before = store.state;
      const {item, index} = deletions.at(-1);
      const {additions, skipped} = planMerge(before.items, [item]);
      if (skipped) {
        deletions.pop();
        render();
        editor.notify('Эта формула уже есть в библиотеке.');
        ui.query.focus();
        return;
      }
      const restore = record => commit(before, addItem(before.items, record, index),
        'Формула восстановлена.', () => deletions.pop());
      if (additions[0].renamedFrom) {
        const name = nameField(additions[0].item.name);
        dialog.show({
          label:'Восстановить формулу', focus:name.input, action:'Восстановить',
          content:[note('Имя «' + item.name + '» уже занято. Укажите другое имя для удалённой записи.'), name.label],
          submit:() => restore({...item, name:name.value()}), after:() => ui.query.focus(),
        });
        return;
      }
      await restore(item);
      ui.query.focus();
    } catch (error) { report(error); }
  };
  ui.save.onclick = saveDraft;
  ui.query.oninput = () => {page = 0; render();};
  function turn(delta) {
    page += delta;
    render();
    ui.list.querySelector('button')?.focus();
  }
  ui.back.onclick = () => turn(-1);
  ui.forward.onclick = () => turn(1);
  ui.upload.onclick = importFile;
  ui.download.onclick = () => exportBackup(store.state.items, dialog, editor.notify).catch(report);
  editor.onChange(draft => {
    draftReady = draft.ready;
    syncSave();
  });
  async function load() {
    if (busy) return;
    if (document.activeElement === ui.reload) ui.query.focus({preventScroll:true});
    busy = 'Открываем библиотеку…';
    render();
    try { return (await store.load()).mode; }
    finally {
      busy = '';
      render();
    }
  }
  ui.reload.onclick = () => load().catch(report);
  return {ready:load()};
}
