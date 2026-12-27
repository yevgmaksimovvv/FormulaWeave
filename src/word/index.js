import { wordOutcome } from '../core/result.js';
import { createWordClient, inspectEquation, wordWebView } from './client.js';

export { createWordClient, wordWebView } from './client.js';

const command = 'Применить в Word';
const labels = {
  caret: 'Вставить 1 формулу у курсора',
  equation: 'Заменить 1 формулу',
  text: 'Заменить текст одной формулой',
};

// Mount after createEditor(). Nothing is added to a portable browser session.
// No write is triggered by startup, editing, import, Undo or a late host reply.
export function installWord(editor, { webview = wordWebView(), timeoutMs, onState } = {}) {
  if (!webview) return null;
  const client = createWordClient({ webview, timeoutMs, onState(state) {
    if (state.status === 'idle') {
      target = approval = null;
      render();
    }
    onState?.(state);
  } });
  let target = null;
  let approval = null;
  let busy = false;
  let closed = false;
  let visit = 0;
  const localNotice = { untilPanelChange: true };

  const read = editor.addAction({
    id: 'word-selection', label: 'Получить из Word',
    title: 'Получить текущее выделение или новую точку вставки из Word',
    onClick: () => refresh(false),
  });
  const apply = editor.addAction({
    id: 'word-insert', label: command, title: command, primary: true, onClick: insert,
  });

  const destination = apply.ownerDocument?.createElement('small');
  if (destination) {
    destination.id = 'word-target';
    apply.after(destination);
    apply.setAttribute('aria-describedby', destination.id);
  }

  function canWrite(draft) {
    return !busy && target && draft.ready && !draft.error && draft.revision !== target.needsEdit;
  }

  function render(draft = editor.getDraft()) {
    if (closed) return;
    if (approval && approval.draft !== draft.revision) approval = null;
    read.disabled = busy;
    apply.disabled = !canWrite(draft);
    apply.textContent = approval ? (target.kind === 'caret' ? 'Подтвердить вставку' : 'Подтвердить замену') :
      command;
    const detail = target ? 'Документ Word №' + target.bindingNumber + ' · ' + labels[target.kind] : '';
    if (destination) {
      destination.hidden = !target;
      destination.textContent = detail;
    }
    apply.title = !target ? 'Сначала получите выделение из Word' :
      draft.revision === target.needsEdit ? 'После ошибки чтения сначала измените формулу' : detail;
  }

  const unsubscribe = editor.onChange(draft => {
    approval = null;
    render(draft);
  });

  const leave = editor.onPanelChange?.(() => {
    visit++;
    // A linked equation survives reading another panel, a pending second
    // click on a destructive command does not.
    if (approval) {
      approval = null;
      render();
    }
  });

  function load(source, format, context) {
    editor.setDraft(source, format, { context });
    editor.openPanel('editor');
    editor.focus();
  }

  // The host checks its own target revision independently. The editor
  // also knows about an in-progress IME edit before its draft changes.
  function capture() {
    // Taking the checkpoint first commits any pending field input.
    const check = editor.checkpoint?.();
    const draft = editor.getDraft();
    return { draft, isCurrent: check ?? (() => editor.getDraft().revision === draft.revision) };
  }

  async function refresh(initial) {
    if (closed || busy) return;
    const { draft: before, isCurrent } = capture();
    if (!isCurrent()) return;
    const requested = visit;
    busy = true;
    target = approval = null;
    render(before);
    try {
      const result = await client.selection({ explicit: !initial });
      if (closed || requested !== visit || result.revision !== client.state.revision ||
          (editor.getPanel && editor.getPanel() !== 'editor')) return;
      if (result.kind === 'unsupported') {
        editor.notify(result.reason, 'warning');
        return;
      }
      if (!isCurrent()) {
        editor.notify('Черновик изменился во время запроса. Получите выделение из Word ещё раз.', 'warning');
        return;
      }

      const context = 'word.' + result.revision;
      const link = { kind: result.kind, revision: result.revision, bindingNumber: result.bindingNumber, context, warnings: [] };
      if (result.kind === 'equation') {
        if (initial && (before.revision !== 0 || before.source || before.tree || before.context)) {
          editor.notify('Черновик сохранён. Чтобы открыть выбранное уравнение, нажмите «Получить из Word».');
          return;
        }
        try {
          link.warnings = result.warnings;
          load(result.omml, 'omml', context);
        } catch {
          editor.notify('Не удалось полностью прочитать уравнение. Замена отключена. Проверьте исходник в Word.', 'error');
          return;
        }
        if (link.warnings.length) {
          editor.notify('Проверьте исходную формулу перед заменой. ' + link.warnings.join(' '), 'warning');
        } else {
          editor.notify('Открыто уравнение Word.', 'info', localNotice);
        }
      } else if (result.kind === 'text') {
        let message = 'В Word выделен текст. Для его замены потребуется подтверждение.';
        if (!initial) {
          try { load(result.text, 'auto', context); }
          catch {
            // A rejected import must not offer a one-click path to the unrelated
            // formula that happened to be open before the user requested it.
            link.needsEdit = before.revision;
            message = 'Не удалось прочитать выделенный текст как формулу. Черновик сохранён. Для замены измените формулу и подтвердите действие.';
          }
        }
        editor.notify(message, link.needsEdit == null ? 'info' : 'warning', link.needsEdit == null ? localNotice : undefined);
      } else {
        editor.notify('Точка вставки в Word выбрана.', 'info', localNotice);
      }
      target = link;
    } catch (error) {
      if (!closed && requested === visit && (!editor.getPanel || editor.getPanel() === 'editor')) editor.notify(error.message, 'error');
    } finally {
      busy = false;
      if (!closed) render();
    }
  }

  async function insert() {
    if (closed || busy || !target || (editor.getPanel && editor.getPanel() !== 'editor')) return;
    const { draft, isCurrent } = capture();
    if (!canWrite(draft) || !isCurrent()) return;
    let output;
    try {
      output = editor.exportFormula(wordOutcome.format);
    } catch (error) {
      approval = null;
      editor.notify(error.message, 'error');
      render();
      return;
    }

    const warnings = new Set([...target.warnings, ...draft.warnings, ...output.warnings]);
    if (target.kind === 'text') warnings.add('Выделенный текст в Word будет заменён уравнением.');
    if (target.kind === 'equation' && (!draft.context || draft.context !== target.context)) {
      warnings.add('Черновик открыт отдельно. Будет заменено ранее выбранное уравнение Word.');
    }
    if (warnings.size && (approval?.draft !== draft.revision || approval.target !== target.revision ||
        approval.omml !== output.text)) {
      approval = { draft: draft.revision, target: target.revision, omml: output.text };
      render(draft);
      editor.notify([...warnings, 'Для продолжения нажмите «' + apply.textContent + '».'].join(' '), 'warning', localNotice);
      return;
    }

    const current = target;
    const confirmWarnings = !!approval;
    busy = true;
    target = approval = null;
    render(draft);
    try {
      editor.notify('');
      const result = await client.insert({
        revision: current.revision, omml: output.text, replaceText: current.kind === 'text', confirmWarnings,
      });
      if (closed || result.revision !== client.state.revision) return;
      const receiver = result.outcome?.receiver;
      if (receiver?.check !== 'readback' || receiver.kind !== wordOutcome.expected.kind) {
        editor.notify('Вставка не подтверждена. Проверьте уравнение в Word.', 'warning');
        return;
      }
      if (!isCurrent()) {
        editor.notify('Word принял предыдущую версию. Текущий черновик сохранён. Обновите выделение.', 'warning');
        return;
      }
      let imported;
      try { imported = inspectEquation(result.omml); }
      catch {
        editor.notify('Не удалось прочитать ответ Word. Проверьте уравнение в документе.', 'warning');
        return;
      }
      // Never replace a draft with the host's normalized representation.
      // A new insertion (or a confirmed replacement from a detached draft)
      // belongs to the new target. Undo must not authorize old snapshots.
      const linked = current.kind !== 'caret' && current.context === draft.context;
      const context = linked ? current.context : 'word.' + result.revision;
      if (!linked && !editor.bindDraftContext(draft.revision, context, draft.context)) {
        editor.notify('Запись принята Word. Чтобы продолжить правку, получите уравнение из Word.', 'warning');
        return;
      }
      target = { kind: result.kind, revision: result.revision, bindingNumber: result.bindingNumber, context, warnings: imported };
      const message = current.kind === 'caret' ? 'Уравнение вставлено в Word.' : 'Замена в Word выполнена.';
      const notices = result.normalizedAsterisk ?
        ['Word сохранил математический знак ∗ как *. Исходник в редакторе сохранён.', ...imported] : imported;
      editor.notify([message, ...notices].join(' '), notices.length ? 'warning' : 'success',
        notices.length ? undefined : localNotice);
    } catch (error) {
      if (!closed) editor.notify(error.message, 'error');
    } finally {
      busy = false;
      if (!closed) render();
    }
  }

  function dispose() {
    if (closed) return;
    closed = true;
    target = approval = null;
    unsubscribe();
    leave?.();
    client.dispose();
    read.remove();
    destination?.remove();
    apply.remove();
  }

  return Object.freeze({ ready: refresh(true), refresh: () => refresh(false), invalidate: client.invalidate, dispose });
}
