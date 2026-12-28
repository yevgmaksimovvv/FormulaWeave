import {button, element, labelButton, preview} from '../library/components.js';
import {formats} from '../ui/model.js';
import {types, readLocalFile, previewFile, previewExport} from './model.js';
import {editProject, previewProject} from './macros.js';
import {projectSearch} from '../ui/project-search.js';
import {openEquation} from './equation.js';
import {FileProblem, chooseFormula, saveFormula} from './io.js';

const fileIcon = '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2.5h8l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-17a1 1 0 0 1 1-1ZM14 3v5h5M8.5 12h7m-7 4h5"/></svg>';
const stale = 'Черновик изменился. Откройте окно файла заново.';
const supportedText = 'Одна формула в UTF-8 (.tex, .mml, .xml, .txt) или окружения equation, align, gather и cases в .tex.';
const modeName = format => types[format].name + ' · ' + types[format].suffix;

function textBox(label, value) {
  const field = element('textarea', 'ff-text');
  field.setAttribute('aria-label', label);
  field.readOnly = true;
  field.rows = 3;
  field.spellcheck = false;
  field.value = value;
  return field;
}

function controls() {
  const dialog = element('dialog', 'ff-dialog');
  dialog.setAttribute('aria-labelledby', 'ff-title');
  const header = element('header');
  const title = element('h2', '', 'Файл формулы');
  title.id = 'ff-title';
  const close = labelButton(button('', '', 'close'), 'Закрыть');
  header.append(title, close);

  const modes = element('div', 'ff-modes');
  modes.setAttribute('role','group');
  modes.setAttribute('aria-label','Действие с файлом');
  const open = button('Открыть', '', 'upload');
  const save = button('В файл', '', 'download');
  const macros = button('Макросы','ff-macros');
  const search = button('Поиск','ff-search');
  modes.append(open, macros, search, save);

  const input = element('div', 'ff-input');
  const choose = button('Выбрать файл', 'primary');
  const supported = element('p', 'ff-muted', supportedText);
  supported.id = 'ff-supported';
  choose.setAttribute('aria-describedby', supported.id);
  input.append(choose, supported);

  const picker = element('label', 'ff-picker', 'Формат файла');
  const select = element('select');
  select.setAttribute('aria-label','Формат файла');
  picker.append(select);
  const output = element('div', 'ff-output');
  const feedback = element('p', 'ff-feedback');
  feedback.setAttribute('role','status');
  const footer = element('div', 'ff-footer');
  const cancel = button('Отмена');
  const submit = button('', 'primary');
  footer.append(cancel, submit);
  dialog.append(header, modes, input, picker, output, feedback, footer);
  return {dialog, close, open, macros, search, save, input, choose, supported, picker, select, output, feedback, cancel, submit};
}

export function installFormulaFiles(editor, opened) {
  const trigger = button('Файл', 'ff-trigger');
  trigger.insertAdjacentHTML('afterbegin', fileIcon);
  trigger.setAttribute('aria-haspopup','dialog');
  trigger.title = 'Открыть или сохранить файл формулы';
  document.querySelector('#editorPanel .source-head .format').after(trigger);
  const panel = document.getElementById('editorPanel');
  let active, preferred;

  trigger.onclick = () => launch(false);
  return () => launch(true);

  function launch(chooseAgain) {
    if (editor.getPanel() !== 'editor' || document.querySelector('dialog[open]')) return;
    active?.dispose();
    const snapshot = editor.getDraft();
    const key = editor.getDraftKey();
    const original = editor.getAppearance()?.base ?? snapshot;
    const ui = controls();
    const {dialog} = ui;
    const lifecycle = new AbortController();
    const session = {dispose};
    active = session;
    let equation;
    let mode, selected, record, consent, pending, applying = false;
    let saving = preferred ?? (Object.hasOwn(types,snapshot.viewFormat) ? snapshot.viewFormat : snapshot.format);
    if (!Object.hasOwn(types, saving)) saving = 'latex';

    function live() {
      if (active !== session || !dialog.open || editor.getPanel() !== 'editor' || panel.hidden ||
          document.querySelector('dialog[open]:not(.ff-dialog)')) return false;
      const current = editor.getDraft();
      return key === editor.getDraftKey() && current.revision === snapshot.revision && current.context === snapshot.context;
    }
    function dispose() {
      if (active !== session) return;
      active = null;
      pending?.abort();
      lifecycle.abort();
      unsubscribe();
      stopNavigation();
      if (dialog.open) dialog.close();
      dialog.remove();
    }
    function dismiss() {
      if (pending?.committing) return;
      dispose();
    }
    function invalidate() {
      if (applying || active !== session) return;
      const message = pending?.committing ? 'Черновик изменился после начала записи. Проверьте файл.' : stale;
      dispose();
      if (editor.getPanel() === 'editor') editor.notify(message, 'warning');
    }
    const unsubscribe = editor.onChange(invalidate);
    const stopNavigation = editor.onPanelChange(dispose);
    const options = {capture:true, signal:lifecycle.signal};
    window.addEventListener('pagehide', dispose, options);
    // Scope the host's shortcuts to this modal only while it owns focus.
    window.addEventListener('keydown', event => {
      if (event.isComposing || !dialog.open || !dialog.contains(event.target) && event.target !== document.body) return;
      if (event.key === 'Escape' || event.altKey && /^Digit[1-4]$/.test(event.code)) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') dismiss();
      }
    }, options);
    document.addEventListener('focusin', event => {
      const other = event.target.closest?.('dialog[open]');
      if (other && other !== dialog) dispose();
    }, options);
    dialog.oncancel = event => {event.preventDefault(); dismiss();};
    dialog.onclose = dispose;
    ui.cancel.onclick = ui.close.onclick = dismiss;

    function say(text = '', error = false, announceOnly = false) {
      ui.feedback.classList.toggle('sr-only', announceOnly);
      ui.feedback.classList.toggle('ff-error', error);
      ui.feedback.textContent = text;
    }
    function updateButtons() {
      const busy = !!pending;
      ui.search.disabled = ui.macros.disabled = ui.open.disabled = ui.choose.disabled = ui.select.disabled = busy;
      ui.save.disabled = busy || !snapshot.ready;
      ui.close.disabled = ui.cancel.disabled = !!pending?.committing;
      if (consent) consent.disabled = busy;
      ui.submit.disabled = busy || !record || !!consent && !consent.checked;
      ui.output.inert = busy && (!!equation || mode === 'macros' || mode === 'search');
      ui.submit.textContent = equation || mode === 'macros' ? 'Сохранить копию .tex' : mode === 'open' ? 'Открыть в редакторе' : 'Сохранить файл';
      ui.submit.hidden = mode === 'search' || mode === 'open' && !selected;
      ui.output.setAttribute('aria-busy',String(busy));
    }
    function begin(message) {
      if (pending) return;
      if (!live()) return invalidate();
      const request = new AbortController();
      pending = request;
      ui.cancel.focus({preventScroll:true});
      updateButtons();
      say(message);
      return request;
    }
    function check(request) {
      if (pending !== request || request.signal.aborted) throw Error(stale);
      if (!live()) {
        invalidate();
        throw Error(stale);
      }
    }
    function complete(request) {
      if (active !== session || pending !== request) return;
      pending = null;
      updateButtons();
    }
    function failure(error, message, local = false) {
      if (active !== session) return;
      if (dialog.open && !live()) return invalidate();
      say(error instanceof FileProblem || local && error?.constructor === Error ? error.message : message, true);
    }
    function showOriginal() {
      const details = element('details');
      const inputFormat = formats[original.format];
      details.append(element('summary', '', inputFormat ? 'Исходник · ' + inputFormat : 'Исходник'),
        textBox('Исходник формулы', original.source));
      ui.output.append(details);
    }
    function showEquation(session) {
      const source = element('div','ff-source');
      const area = textBox('Текст .tex',session.original);
      source.append(element('strong','','Текст .tex'),area);
      ui.output.append(source);
      const {issue,missing} = session;
      if (issue) {
        const offset = n => session.original.slice(0,n).replace(/\r\n/g,'\n').length;
        area.setSelectionRange(offset(issue.start),offset(issue.end));
        const line = area.value.slice(0,offset(issue.start)).split('\n').length;
        say('Строка ' + line + '. ' + issue.message + (missing ? ' Введите команду завершения для вставки в копию.' : ' Только чтение.'),true);
      }
      if (!session.targets.length && !missing) {
        if (!issue) say('Только чтение. Не найдена степень или простой аргумент функции для точечной правки.');
        return;
      }
      const hasArgument = session.targets.some(t => t.kind === 'argument');
      const target = element('select','ff-target');
      target.append(new Option('Выберите позицию',''));
      // Compute textarea offsets in one pass. Keep byte checks on the original.
      let cursor = 0, skipped = 0;
      const positions = session.targets.map(({start,kind,value,environment,row},i) => {
        while (cursor < start) {
          if (session.original[cursor] === '\r' && session.original[cursor+1] === '\n') skipped++;
          cursor++;
        }
        const offset = start - skipped;
        target.append(new Option((i+1) + (kind === 'argument' ? '. Аргумент ' : '. Степень ') + value + ' · ' + environment + ', строка ' + row + ' · позиция ' + (offset+1),String(i)));
        return offset;
      });
      const digit = element('input',missing ? 'ff-digit ff-repair' : 'ff-digit');
      if (missing || hasArgument) digit.style.width = '13em';
      else digit.inputMode = 'numeric';
      digit.autocomplete = 'off';
      const picker = element('label','ff-picker',hasArgument ? 'Место правки' : 'Показатель степени');
      picker.append(target);
      const value = element('label','ff-picker',missing ? 'Закрывающая команда' : hasArgument ? 'Новое значение' : 'Новая цифра (0–9)');
      value.append(digit);
      const actions = element('div','ff-actions');
      const change = button(missing ? 'Вставить команду' : 'Заменить','ff-change');
      const undo = button('Отменить правку','ff-undo');
      const redo = button('Повторить','ff-redo');
      actions.append(change,undo,redo);
      if (missing) ui.output.append(element('p','ff-muted','Вставьте ' + missing + ' в конце окружения.'),value,actions);
      else ui.output.append(element('p','ff-muted',hasArgument ? 'В аргументе допустимы латинские буквы, цифры и знаки + или - между ними. Для степени введите одну цифру.' : 'Выберите одну позицию для замены в копии. Исходный файл и черновик останутся без изменений.'),picker,value,actions);
      const chosen = () => session.targets[target.value];
      function refresh() {
        target.disabled = digit.disabled = session.changed;
        const item = chosen();
        const valid = missing ? digit.value === missing : item && digit.value !== item.value &&
          (item.kind === 'argument' ? digit.value.length <= 64 && /^[a-zA-Z0-9]+(?:[+-][a-zA-Z0-9]+)*$/.test(digit.value) : /^[0-9]$/.test(digit.value));
        change.disabled = session.changed || !valid;
        undo.disabled = !session.changed;
        redo.disabled = !session.canRedo;
        record = session.changed ? {format:'latex',copy:true,text:session.text,originalName:selected.name} : null;
        updateButtons();
      }
      function highlight() {
        const item = chosen();
        if (missing) {
          const end = area.value.length - session.original.slice(issue.start).replace(/\r\n/g,'\n').length;
          return area.setSelectionRange(end-(session.changed ? missing.length : 0),end);
        }
        if (!item) return area.setSelectionRange(0,0);
        // The textarea normalises CRLF. Never use its value or offsets for saving.
        const position = positions[target.value];
        area.setSelectionRange(position,position+(session.changed ? digit.value.length : item.value.length));
      }
      target.onchange = () => { highlight(); refresh(); };
      digit.oninput = refresh;
      let last;
      function act(action) {
        if (pending || equation !== session || !live()) return;
        if (!action()) return say('Правка отклонена. Проверьте текст и место правки.',true);
        if (session.changed) {
          target.value = last.index;
          digit.value = last.digit;
        }
        area.value = session.text;
        highlight();
        refresh();
        say(session.changed ? 'Копия проверена. Байты за пределами правки совпадают.' : 'Правка отменена. Восстановлен исходный текст.');
        (session.changed ? undo : redo).focus();
      }
      change.onclick = () => act(() => {
        if (!(missing ? session.repair(digit.value) : session.change(chosen(),digit.value))) return false;
        last = {index:target.value,digit:digit.value};
        return true;
      });
      undo.onclick = () => act(session.undo);
      redo.onclick = () => act(session.redo);
      refresh();
    }
    function showProject() {
      const original = selected ? new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(selected.bytes) : '';
      const area = textBox('Исходник проекта LaTeX',selected?.text ?? '');
      area.classList.add('ff-project');
      area.readOnly = false;
      area.rows = 5;
      area.autocomplete = 'off';
      area.placeholder = '\\newcommand{\\R}{\\mathbb{R}}\n\\R^n\\to\\R';
      const source = element('label','ff-source','Исходник проекта LaTeX');
      source.append(area);
      const verify = button('Проверить и показать','ff-preview-macros');
      const view = element('div','ff-expression');
      ui.output.append(source,element('p','ff-muted','Введите определения \\newcommand и одну формулу. Например, \\newcommand{\\sq}[1]{#1^2} и \\sq{x}. Определения действуют только в этом файле. Сохраните копию до смены режима или закрытия окна.'),verify,view);
      function clear() {
        record = null;
        view.replaceChildren();
        say();
        updateButtons();
      }
      const plain = text => text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
      const history = [original];
      let at = 0, range, precise = true;
      area.onbeforeinput = event => {
        const {selectionStart:start,selectionEnd:end} = area;
        range = {start,end};
        if (start === end && event.inputType === 'deleteContentBackward') range.start--;
        if (start === end && event.inputType === 'deleteContentForward') range.end++;
      };
      area.oninput = event => {
        clear();
        const selection = range;
        range = undefined;
        const value = area.value;
        const undo = event.inputType === 'historyUndo', redo = event.inputType === 'historyRedo';
        if (!precise && (plain(history[at]) === value || history[at] === value)) {
          precise = true;
          return;
        }
        if (undo || redo) {
          const step = undo ? -1 : 1;
          for (let i=at+step; i>=0 && i<history.length; i+=step) {
            if (plain(history[i]) === value || history[i] === value) {
              at = i;
              precise = true;
              return;
            }
          }
        }
        try {
          if (value === plain(original)) {
            precise = true;
            if (undo) { at = 0; return; }
          } else if (undo || redo || !precise) {
            throw Error('Не удалось сверить окончания строк после отмены. Вернитесь к исходной записи.');
          }
          const prior = history[at];
          // A BOM pasted into an empty field already belongs to the field.
          const visibleBom = value.startsWith('\uFEFF') || !original.startsWith('\uFEFF');
          const next = value === plain(original) ? original : editProject(
            visibleBom ? prior.replace(/^\uFEFF/,'') : prior, value, selection);
          // Removing text between a lone CR and LF must not silently
          // coalesce two displayed line breaks into one.
          if (plain(next) !== value && next.replace(/\r\n?/g,'\n') !== value) {
            throw Error('При правке слились два переноса строки. Отмените правку и проверьте границы строк.');
          }
          history.splice(at+1);
          history.push(next);
          if (history.length > 65) history.splice(1,1);
          at = history.length-1;
        } catch (error) {
          precise = false;
          failure(error,'Проверьте размер записи.',true);
        }
      };
      verify.onclick = () => {
        if (pending || mode !== 'macros' || !area.isConnected || !live()) return;
        clear();
        try {
          if (!precise) throw Error('Проверьте исходные окончания строк. Сохранение копии остановлено.');
          const project = previewProject(history[at]);
          view.append(preview(project.tree));
          record = {format:'latex',copy:true,text:project.text,originalName:selected?.name ?? ''};
          say(['В копии останутся исходные вызовы макросов.',...project.warnings].join(' '));
          updateButtons();
        } catch (error) {
          failure(error,'Не удалось показать формулу. Проверьте проект.',true);
        }
      };
    }
    function reveal(asFragment = false) {
      ui.output.replaceChildren();
      record = consent = null;
      say();
      try {
        if (mode === 'search') return projectSearch(ui.output,say,runFile);
        if (mode === 'macros') return showProject();
        if (mode === 'open' && !selected) return;
        equation = !asFragment && mode === 'open' ? openEquation(selected) : null;
        if (equation) {
          // A plain cases fragment was already supported by the formula editor.
          // Keep the import path available alongside precise editing.
          let fragment = false;
          if (/\\begin\s*\{cases\}/.test(selected.text) &&
              !/\\(?:begin|end)\s*\{(?:(?:equation|align|gather)\*?|cases\*)\}/.test(selected.text)) {
            try { fragment = !!previewFile(selected); } catch { /* Retain the exact source. */ }
          }
          if (!fragment || equation.targets.length) {
            showEquation(equation);
            if (fragment) {
              const regular = button('Открыть исходник как формулу','ff-as-formula');
              regular.onclick = () => {
                if (pending || !equation || !live()) return;
                if (equation.changed) return say('Сначала отмените правку копии или сохраните её.',true);
                reveal(true);
                ui.choose.focus();
              };
              ui.output.append(regular);
            }
            return;
          }
          equation = null;
        }
        const data = mode === 'save' ? previewExport(snapshot, saving) : previewFile(selected, ui.select.value || undefined);
        const box = element('div', 'ff-expression');
        box.append(preview(data.tree));
        const source = element('div', 'ff-source');
        const label = mode === 'open' ? 'Содержимое файла' : '1 формула · ' + types[saving].suffix;
        const caption = element('div', 'ff-caption');
        caption.append(element('strong', '', label), element('span', '', 'UTF-8'));
        source.append(caption, textBox(label, data.text));
        ui.output.append(box, source);
        if (mode === 'save') {
          ui.output.append(element('p','ff-muted',types[saving].hint));
          if (data.warnings.length || original.source !== data.text) showOriginal();
        } else {
          const message = snapshot.source || snapshot.context != null ?
            'Откроется независимая копия. Ctrl + Z вернёт прежний черновик.' :
            'Формула откроется в редакторе без привязки к документу.';
          ui.output.append(element('p','ff-muted',message));
        }
        if (data.warnings.length) {
          const list = element('ul', 'ff-warnings');
          for (const warning of data.warnings) list.append(element('li','',warning));
          const agree = element('label','ff-consent');
          consent = element('input');
          consent.type = 'checkbox';
          list.id = 'ff-warnings';
          consent.setAttribute('aria-describedby',list.id);
          consent.onchange = updateButtons;
          agree.append(consent, 'Продолжить с учётом предупреждений');
          ui.output.append(list, agree);
        }
        record = data;
        const notice = consent ? ' Проверьте предупреждения.' : '';
        say('Предпросмотр обновлён. ' + types[data.format].name + '.' + notice, false, true);
      } catch (error) {
        if (mode === 'save') showOriginal();
        failure(error,'Не удалось подготовить запись. Проверьте формат.',true);
      } finally { updateButtons(); }
    }
    function pickFormats(list, initial) {
      ui.picker.hidden = !list.length;
      ui.select.replaceChildren(...list.map(format => new Option(modeName(format),format)));
      ui.select.value = initial || '';
    }
    function resetChoice() {
      equation = selected = null;
      ui.choose.textContent = 'Выбрать файл';
      ui.choose.className = 'primary';
      ui.supported.textContent = supportedText;
    }
    function setMode(next) {
      if (pending || next === mode) return;
      mode = next;
      resetChoice();
      ui.macros.setAttribute('aria-pressed',String(mode === 'macros'));
      if (mode === 'macros') ui.supported.textContent = 'Проект .tex в UTF-8. Выберите файл или введите текст ниже.';
      ui.open.setAttribute('aria-pressed',String(mode === 'open'));
      ui.save.setAttribute('aria-pressed',String(mode === 'save'));
      ui.search.setAttribute('aria-pressed',String(mode === 'search'));
      ui.input.hidden = mode === 'save' || mode === 'search';
      pickFormats(mode === 'save' ? Object.keys(types) : [], saving);
      reveal();
      dialog.scrollTop = 0;
    }
    ui.select.onchange = () => {
      if (pending) return;
      if (mode === 'save') saving = ui.select.value;
      reveal();
    };
    ui.search.onclick = () => setMode('search');
    ui.macros.onclick = () => setMode('macros');
    ui.open.onclick = () => setMode('open');
    ui.save.onclick = () => setMode('save');

    ui.choose.onclick = async () => {
      const request = begin('Выберите файл на этом устройстве.');
      if (!request) return;
      const project = mode === 'macros';
      if (!project) {
        resetChoice();
        record = consent = null;
        ui.output.replaceChildren();
        pickFormats([]);
        updateButtons();
      }
      let reading = false;
      try {
        const file = await chooseFormula(request.signal, () => check(request));
        check(request);
        if (!file) return say('Выбор отменён.');
        reading = true;
        say('Проверяем запись…');
        if (project && !/\.tex$/i.test(file.name)) throw Error('Выберите проект .tex.');
        const data = await readLocalFile(file,project);
        check(request);
        selected = {...data,name:file.name};
        const txt = data.extension === '.txt';
        pickFormats(txt ? ['ascii','unicodemath'] : [],
          /[^\x00-\x7F]/u.test(data.text) ? 'unicodemath' : 'ascii');
        ui.choose.textContent = 'Другой файл';
        ui.choose.className = '';
        ui.supported.textContent = txt ? 'Текстовый файл · .txt' : data.extension;
        reveal();
        if (record && !txt) ui.supported.textContent = types[record.format].name + ' · ' + data.extension;
      } catch (error) {
        failure(error,'Не удалось открыть файл. Проверьте доступ и повторите выбор.',reading);
      } finally {
        complete(request);
        if (active === session && !pending) {
          const field = project ? ui.output.querySelector('.ff-project') : equation && ui.output.querySelector(equation.missing ? '.ff-repair' : equation.targets.length ? '.ff-target' : '.ff-text');
          (field || (ui.picker.hidden ? ui.choose : ui.select)).focus();
        }
      }
    };
    ui.submit.onclick = async () => {
      if (!record || pending || consent && !consent.checked) return;
      if (!live()) return invalidate();
      const data = record;
      if (mode === 'open' && !data.copy) {
        applying = true;
        try {
          editor.setDraft(data.text, data.format, {context:null});
          if (active !== session) return;
          preferred = data.format;
          opened?.(selected.name);
          dispose();
          editor.focus();
          const warned = data.warnings.length || !document.getElementById('warning').hidden;
          editor.notify(warned ? '' : 'Формула открыта.', 'success');
        } catch (error) {
          applying = false;
          failure(error,'Не удалось открыть формулу. Текущий черновик сохранён.');
        }
        return;
      }
      return runFile(null,true,data);
    };
    async function runFile(task,save=false,data) {
      const request = begin(save ? 'Готовим файл…' : 'Ищем в выбранных файлах…');
      if (!request) return;
      let verifying = !!task;
      try {
        if (task) {
          data = await task();
          check(request);
          if (!save) return data;
          verifying = false;
        }
        const result = await saveFormula(data, () => check(request), () => {
          check(request);
          request.committing = true;
          say('Завершаем запись…');
          updateButtons();
        });
        check(request);
        if (!result) return say('Сохранение отменено.');
        if (!data.copy) preferred = data.format;
        dispose();
        editor.notify(result);
      } catch (error) {
        if (verifying) failure(error,'Не удалось проверить файлы. Повторите выбор.',true);
        else failure(error,'Сохранение не подтверждено. Проверьте файл и повторите с новым именем.');
      } finally {
        complete(request);
        if (active === session && !task) ui.submit.focus();
      }
    }

    setMode(snapshot.ready && !chooseAgain ? 'save' : 'open');
    document.body.append(dialog);
    dialog.showModal();
    (mode === 'save' ? ui.select : ui.choose).focus();
    if (chooseAgain) ui.choose.click();
  }
}
