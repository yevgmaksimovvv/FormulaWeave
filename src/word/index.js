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
  let generation = 0;
  let queued = false;
  let writing = false;
  let uncertain = false;
  // Only a successful import or checked write establishes a clean baseline.
  // Never identify a range by its visible formula or window label.
  let baseline = null;
  let pendingMove = null;
  let navigation = false;

  function remember(result, context) {
    baseline = { revision: editor.getDraft().revision, context,
      equationId: result.equationId, omml: result.omml };
  }

  function changed({ data }) {
    if (closed || data?.id != null) return;
    if (data?.action === 'navigation.available' && Object.keys(data).length === 1) {
      navigation = true;
      render();
      return;
    }
    if (navigation && data?.action === 'editor.quick' && Object.keys(data).length === 1) {
      if (!writing && !uncertain && !apply.ownerDocument?.querySelector('dialog[open]')) {
        if (editor.getPanel && editor.getPanel() !== 'editor') editor.openPanel('editor');
        if (editor.getPanel && editor.getPanel() !== 'editor') return;
        editor.focus();
        if (!busy) changed({data:{action:'selection.changed'}});
      }
      return;
    }
    const automatic = data?.action === 'selection.changed' && Object.keys(data).length === 1;
    if (!automatic && data?.action !== 'tools.invalidated') return;
    generation++;
    target = approval = null;
    queued = automatic && !uncertain;
    render();
    if (!editor.getPanel || editor.getPanel() === 'editor') {
      if (uncertain) editor.notify('Сначала проверьте результат записи в Word и нажмите «Получить из Word».', 'warning');
      else editor.notify('');
    }
    // A pending write must complete its readback, never be resubmitted.
    if (automatic && !writing) client.invalidate();
    drain();
  }

  function drain() {
    if (closed || busy || !queued || uncertain || (editor.getPanel && editor.getPanel() !== 'editor')) return;
    queued = false;
    void refresh(true, true);
  }
  const localNotice = { untilPanelChange: true };

  const read = editor.addAction({
    id: 'word-selection', label: 'Получить из Word',
    title: 'Получить текущее выделение или новую точку вставки из Word',
    onClick: () => refresh(false),
  });
  const apply = editor.addAction({
    id: 'word-insert', label: command, title: command, primary: true, onClick: insert,
  });

  const before = editor.addAction({id:'word-previous',label:'← Назад',
    title:'Предыдущее уравнение',onClick:() => move('previous')});
  const after = editor.addAction({id:'word-next',label:'Далее →',
    title:'Следующее уравнение',onClick:() => move('next')});
  const leaveWord = editor.addAction({id:'word-return',label:'К тексту',
    title:'Вернуться к выделению в Word (Esc)',onClick:() => move('return')});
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
    if (pendingMove && (draft.revision !== pendingMove.revision ||
        target?.revision !== pendingMove.target || pendingMove.visit !== visit)) pendingMove = null;
    const available = navigation && !!target?.equationId;
    for (const button of [before, after, leaveWord]) {
      button.disabled = busy || !available;
      button.hidden = !navigation || !available && !busy;
    }
    before.textContent = pendingMove?.action === 'previous' ? 'Подтвердить переход' : '← Назад';
    after.textContent = pendingMove?.action === 'next' ? 'Подтвердить переход' : 'Далее →';
    read.disabled = busy;
    apply.disabled = !canWrite(draft);
    apply.textContent = approval ? (target.kind === 'caret' ? 'Подтвердить вставку' : 'Подтвердить замену') :
      command;
    const detail = target ? 'В этом окне Word · ' + target.bindingMark + ' · ' + labels[target.kind] : '';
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
    if (approval || pendingMove) {
      pendingMove = approval = null;
      render();
    }
    drain();
  });

  function load(source, format, context, automatic = false) {
    editor.setDraft(source, format, { context });
    if (!automatic) {
      editor.openPanel('editor');
      editor.focus();
    }
  }

  // The host checks its own target revision independently. The editor
  // also knows about an in-progress IME edit before its draft changes.
  function capture() {
    // Taking the checkpoint first commits any pending field input.
    const check = editor.checkpoint?.();
    const draft = editor.getDraft();
    return { draft, isCurrent: check ?? (() => editor.getDraft().revision === draft.revision) };
  }

  function move(action) {
    if (closed || !navigation || busy || !target?.equationId || (editor.getPanel && editor.getPanel() !== 'editor')) return;
    const {draft, isCurrent} = capture();
    if (!isCurrent()) return;
    const dirty = !baseline || draft.revision !== baseline.revision || draft.context !== baseline.context;
    if (action !== 'return' && dirty && !(pendingMove?.action === action && pendingMove.revision === draft.revision &&
        pendingMove.target === target.revision && pendingMove.visit === visit)) {
      approval = null;
      pendingMove = {action,revision:draft.revision,target:target.revision,visit};
      render();
      editor.notify('Есть неприменённая правка. Переход заменит ввод. Сохраните версию или подтвердите переход.', 'warning');
      return;
    }
    pendingMove = null;
    return refresh(false, false, action);
  }

  function escape(event) {
    if (closed || !navigation || busy || !target?.equationId || event.key !== 'Escape' || event.defaultPrevented ||
        event.isComposing || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey ||
        editor.getPanel?.() !== 'editor' || apply.ownerDocument.querySelector('dialog[open]') ||
        event.target?.closest?.('[aria-expanded="true"],[role="menu"],[role="listbox"]')) return;
    event.preventDefault();
    void move('return');
  }
  apply.ownerDocument?.addEventListener('keydown', escape);

  async function refresh(initial, following = false, direction = null) {
    if (closed || busy) return;
    const { draft: before, isCurrent } = capture();
    if (!isCurrent()) return;
    const origin = target;
    const requested = visit;
    const epoch = generation;
    if (!initial) queued = false;
    busy = true;
    target = approval = null;
    render(before);
    try {
      const result = direction ? await client.navigate(direction, origin.revision) :
        await client.selection({ explicit: !initial });
      if (closed || epoch !== generation || result.revision !== client.state.revision) return;
      if (requested !== visit || (editor.getPanel && editor.getPanel() !== 'editor')) {
        if (following) queued = true;
        return;
      }
      if (result.kind === 'unsupported') {
        editor.notify(result.reason, 'warning');
        return;
      }
      if (!isCurrent()) {
        editor.notify('Черновик изменился во время запроса. Получите выделение из Word ещё раз.', 'warning');
        return;
      }

      if (direction === 'return' || result.boundary) {
        if (result.equationId !== origin.equationId || result.omml !== origin.omml)
          throw Error('Выделение изменилось. Нажмите «Получить из Word».');
        target = {...origin, revision:result.revision};
        editor.notify(result.boundary ? (direction === 'previous' ? 'Это первое уравнение.' :
          'Это последнее уравнение.') : 'Ввод в редакторе сохранён. Выделение осталось в Word.', 'info', localNotice);
        return;
      }
      if (!initial) uncertain = false;
      const context = 'word.' + result.revision;
      const link = { kind: result.kind, equationId:result.equationId, omml:result.omml, following, revision: result.revision, bindingMark: result.bindingMark, context, warnings: [] };
      const clean = baseline ? before.revision === baseline.revision && before.context === baseline.context :
        before.revision === 0 && !before.source && !before.tree && !before.context;
      if (initial && result.kind === 'equation' && result.equationId &&
          result.equationId === baseline?.equationId && result.omml === baseline.omml &&
          before.context === baseline.context) {
        target = { ...link, context: baseline.context, warnings: result.warnings };
        editor.notify(clean ? 'Открыто уравнение Word.' : 'Можно продолжить правку выбранного уравнения.',
          'info', localNotice);
        return;
      }
      if (initial && !clean && (following || result.kind === 'equation')) {
        editor.notify('Черновик сохранён. Вернитесь к исходному уравнению или нажмите «Получить из Word» для нового выделения.', 'warning');
        return;
      }
      if (following && result.kind !== 'equation' && baseline && (before.source || before.tree)) {
        // Start a new insertion. An undo to an earlier Word snapshot must
        // not turn a previous equation into an insertion without review.
        load('', 'auto', null, true);
        remember(result, null);
      }
      if (result.kind === 'equation') {
        try {
          link.warnings = result.warnings;
          load(result.omml, 'omml', context, initial);
          remember(result, context);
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
          try {
            load(result.text, 'auto', context);
            remember(result, context);
          }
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
      if (!closed && epoch === generation && requested === visit && (!editor.getPanel || editor.getPanel() === 'editor')) editor.notify(error.message, 'error');
    } finally {
      busy = false;
      if (!closed) render();
      drain();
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

    pendingMove = null;
    const warnings = new Set([...target.warnings, ...draft.warnings, ...output.warnings]);
    if (target.kind === 'caret' && target.following && draft.context && draft.context !== target.context)
      warnings.add('Черновик из другой цели. Подтвердите вставку копии у курсора.');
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
    const epoch = generation;
    writing = true;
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
      target = { kind: result.kind, equationId:result.equationId, omml:result.omml, revision: result.revision, bindingMark: result.bindingMark, context, warnings: imported };
      remember(result, context);
      if (generation !== epoch) {
        target = null;
        return;
      }
      const message = current.kind === 'caret' ? 'Уравнение вставлено в Word.' : 'Замена в Word выполнена.';
      const notices = result.normalizedAsterisk ?
        ['Word сохранил математический знак ∗ как *. Исходник в редакторе сохранён.', ...imported] : imported;
      editor.notify([message, ...notices].join(' '), notices.length ? 'warning' : 'success',
        notices.length ? undefined : localNotice);
    } catch (error) {
      uncertain = true;
      queued = false;
      if (!closed) editor.notify(error.message, 'error');
    } finally {
      writing = false;
      busy = false;
      if (!closed) render();
      drain();
    }
  }

  function dispose() {
    if (closed) return;
    closed = true;
    target = approval = null;
    webview.removeEventListener('message', changed);
    unsubscribe();
    leave?.();
    client.dispose();
    apply.ownerDocument?.removeEventListener('keydown', escape);
    before.remove();
    after.remove();
    leaveWord.remove();
    read.remove();
    destination?.remove();
    apply.remove();
  }

  webview.addEventListener('message', changed);
  return Object.freeze({ ready: refresh(true), refresh: () => refresh(false), invalidate() {
    if (closed) return;
    changed({ data: { action: 'tools.invalidated' } });
    client.invalidate();
  }, dispose });
}
