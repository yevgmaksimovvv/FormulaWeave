import { parseFormula, serializeFormula } from '../core/index.js';
import { checkedOMML } from './sample.js';
import { prepareFormulaExport } from './matrix-export.js';
import { count } from './vocabulary.js';
import { inspectTree } from '../core/inspection.js';
import { el } from './panel-view.js';
import { comparison, expression, position, title } from './results.js';
import { saveDocx } from './save.js';

export function createDialog($) {
  const dialog = $('dialog');
  let active;
  // close приходит асинхронно. После быстрого повторного открытия это
  // событие уже не относится к видимому окну.
  dialog.addEventListener('close', () => { if (!dialog.open) active?.finish(false); });
  return function ask({ heading, action, content, accept, cancel, warnings = [], choice }) {
    if (dialog.open) return;
    const body = $('dialog-body');
    const error = $('dialog-error');
    const confirm = $('confirm');
    body.replaceChildren(...content);
    for (const warning of new Set(warnings)) body.append(el('p', 'dw-warning', warning));
    $('dialog-title').textContent = heading;
    error.hidden = true;
    confirm.textContent = action;
    const request = { finish };
    active = request;
    const current = () => active === request && dialog.open;
    let busy = false;
    function setBusy(value) {
      busy = value;
      confirm.disabled = $('cancel').disabled = $('cancel-x').disabled = value;
      if (choice) choice.disabled = value;
    }
    function finish(accepted) {
      if (active !== request) return;
      active = null;
      setBusy(false);
      confirm.onclick = dialog.oncancel = $('cancel').onclick = $('cancel-x').onclick = null;
      body.replaceChildren();
      if (dialog.open) dialog.close(accepted ? 'confirmed' : '');
      if (!accepted) cancel?.();
    }
    dialog.oncancel = $('cancel').onclick = $('cancel-x').onclick = event => {
      event.preventDefault();
      if (current() && !busy) finish(false);
    };
    confirm.onclick = async () => {
      if (busy || !current()) return;
      setBusy(true);
      try {
        await accept(current);
        finish(true);
      } catch (problem) {
        if (!current() || problem.name === 'AbortError') return;
        error.textContent = problem instanceof DOMException ? 'Не удалось сохранить файл. Выберите доступную папку.' : problem.message;
        error.hidden = false;
      } finally {
        if (current()) {
          setBusy(false);
          confirm.focus();
        }
      }
    };
    setBusy(false);
    dialog.returnValue = '';
    dialog.showModal();
    (choice ?? $('cancel')).focus();
    return () => finish(false);
  };
}

function matrixChoice(preview, writer) {
  // Метки существуют только в предпросмотре. В файл и дерево они не попадают.
  for (const cell of preview.querySelectorAll('mtd > mrow:empty')) {
    const mark = document.createElementNS(cell.namespaceURI, 'mspace');
    mark.setAttribute('width', '.84em');
    mark.setAttribute('height', '.67em');
    mark.setAttribute('depth', '.08em');
    mark.setAttribute('aria-hidden', 'true');
    mark.classList.add('dw-blank-cell');
    cell.append(mark);
  }
  const dimensions = writer.grids.slice(0, 3).map(grid => `${grid.rows} × ${grid.columns}`);
  const size = writer.grids.length === 1 ? `Матрица ${dimensions[0]}`
    : count(writer.grids.length, 'матрица', 'матрицы', 'матриц') +
      ` (${dimensions.join(', ')}${writer.grids.length > 3 ? '…' : ''})`;
  const empty = count(writer.count, 'пустая ячейка', 'пустые ячейки', 'пустых ячеек');
  const caption = el('figcaption', '', `${size} · ${empty}`);
  caption.id = 'dw-grid-size';
  const overflow = el('span', 'dw-grid-scroll', 'Прокрутите формулу, чтобы увидеть всю матрицу.');
  overflow.id = 'dw-grid-scroll';
  overflow.hidden = true;
  caption.append(overflow);
  const figure = el('figure', 'dw-grid-preview');
  figure.append(preview, caption);
  const choice = el('input');
  choice.type = 'checkbox';
  choice.id = 'dw-libreoffice';
  choice.autocomplete = 'off';
  choice.setAttribute('aria-describedby', 'dw-grid-size dw-grid-help');
  const label = el('label', 'dw-writer-label');
  label.append(choice, 'Для LibreOffice Writer');
  const skipped = writer.count === 1 ? 'пустую ячейку' : 'пустые ячейки';
  const help = el('p', '', `Без этой настройки Writer может пропустить ${skipped} и сдвинуть данные. Пунктир виден только здесь.`);
  help.id = 'dw-grid-help';
  const option = el('div', 'dw-writer-option');
  option.append(label, help);
  return { choice, content: [figure, option] };
}

// With a toolbar override draft.source is generated OMML. At this point
// that very representation failed verification. Offer a checked rendering of
// the whole styled tree, or explicitly label the source before the override.
function recoveryText(draft, appearance) {
  if (!appearance) return {text:draft.source};
  for (const [format, name] of [['latex','LaTeX'], ['mathml','MathML']]) {
    try {
      const {text, warnings} = serializeFormula(draft.tree, format);
      if (warnings.length) continue;
      const parsed = parseFormula(text, format);
      if (!parsed.warnings.length && JSON.stringify(parsed.tree) === JSON.stringify(draft.tree)) {
        return {text, note:'В записи ' + name + ' сохранено оформление из редактора.'};
      }
    } catch { /* Try the other checked format before offering the base. */ }
  }
  return {
    text:appearance.base.source,
    note:'Ниже приведена исходная запись до оформления. Выбранные на панели цвет и начертание в этот текст не входят.',
  };
}

export function linkEditor(editor, { $, ask, current, fileVersion, command, onApply, pending, fail, refresh }) {
  let binding = null, returnAction, serial = 0;
  const stale = 'Цель изменилась. Откройте формулу из документа заново.';
  function sync(draft) {
    $('single').hidden = !draft.ready;
    if (!returnAction) return;
    returnAction.hidden = !binding || binding.context !== draft.context;
    returnAction.disabled = !draft.ready;
    returnAction.textContent = !binding?.writable || binding.initial === draft.revision
      ? 'К документу' : 'Проверить замену';
  }
  editor.onChange(sync);
  sync(editor.getDraft());

  function verify(target, draft) {
    const doc = current();
    if (binding !== target || doc !== target.doc || doc.revision !== target.revision || draft.context !== target.context)
      throw Error(stale);
  }
  function showSource(draft, error, replacing) {
    const source = el('textarea', 'dw-original');
    source.readOnly = true;
    source.spellcheck = false;
    source.setAttribute('aria-label', 'Исходная запись');
    const recovery = recoveryText(draft, editor.getAppearance());
    source.value = recovery.text;
    source.rows = 4;
    source.onfocus = () => source.select();
    const select = el('button', 'dw-fragment', 'Выделить исходную запись');
    select.onclick = () => { source.focus(); source.select(); };
    const hint = inspectTree(draft.tree).kinds.has('style')
      ? 'Word хранит оформление у отдельных символов. Знак корня, сумма или скобки могут потерять цвет. Попробуйте оформить только аргументы.'
      : 'Проверьте границы групп, составные обозначения и пустые аргументы формулы.';
    ask({
      heading: replacing ? 'Замена остановлена' : 'Не удалось подготовить DOCX',
      action: 'В редактор',
      content: [
        el('p', 'dw-warning', error.message),
        el('p', '', hint),
        ...(recovery.note ? [el('p', '', recovery.note)] : []),
        el('p', '', 'Чтобы перенести запись как текст, выделите её и нажмите Ctrl + C.'),
        source, select,
      ],
      accept() {
        requestAnimationFrame(() => { editor.openPanel(); editor.focus(); });
      },
    });
  }
  async function returnToDocument() {
    editor.openPanel('docx');
    try {
      const draft = editor.getDraft();
      const target = binding;
      if (!target || target.expired) throw Error(stale);
      verify(target, draft);
      const { bindingId, hit, scope } = target;
      if (!target.writable || JSON.stringify(draft.tree) === target.original) {
        $('rows').querySelector(`[data-id="${hit.objectId}"] .dw-edit`)?.focus();
        if (!target.writable) editor.notify('Изменения не внесены. ' + target.restriction, 'warning');
        return;
      }
      const output = editor.exportFormula('omml');
      let omml;
      try { omml = checkedOMML(output.tree); }
      catch (error) { return showSource(draft, error, true); }
      let plan;
      try { plan = await command('prepare', { edits: [{ bindingId, scope, omml }] }); }
      catch (error) {
        if (pending()) refresh();
        throw error;
      }
      verify(target, editor.getDraft());
      const fragment = scope === 'fragment';
      const compare = el('div', 'dw-comparison');
      compare.append(...comparison(plan.change));
      const notes = [...draft.warnings, ...output.warnings, ...plan.warnings];
      if (pending()) notes.push('Применится только эта правка. Отметки в списке поиска будут сняты.');
      ask({
        heading: fragment ? 'Замена фрагмента' : 'Замена формулы',
        action: fragment ? 'Заменить фрагмент' : 'Заменить формулу',
        content: [el('p', '', $('name').textContent + ' · Копия №' + $('copy').dataset.number + ' · 1 формула'),
          el('p', '', `${title(hit)} · ${position(hit)}`), compare, el('p', 'dw-context', hit.context)],
        warnings: notes,
        async accept() {
          const latest = editor.getDraft();
          verify(target, latest);
          if (latest.revision !== draft.revision) throw Error('Черновик изменился. Сравните формулы ещё раз.');
          await onApply(plan);
          binding = null;
          sync(latest);
        },
        cancel() {
          if (current() === target.doc) {
            command('cancel', { planId: plan.planId }).catch(fail);
            refresh();
          }
          editor.openPanel();
          editor.focus();
        },
      });
    } catch (error) { fail(error); }
  }
  async function edit(hit, scope) {
    const doc = current();
    const context = 'docx-' + (++serial);
    try {
      const before = editor.getDraft();
      const { bindingId, omml, restriction } = await command('bind', { targetId: hit.id, scope });
      if (doc !== current() || editor.getDraft().revision !== before.revision) throw Error(stale);
      editor.setDraft(omml, 'omml', { context });
      const draft = editor.getDraft();
      binding = { doc, bindingId, hit, context, scope, revision: doc.revision, writable: !restriction, restriction,
        initial: draft.revision, original: JSON.stringify(draft.tree) };
      if (!returnAction) returnAction = editor.addAction({
        id: 'dw-return', label: 'К документу', onClick: returnToDocument,
      });
      sync(draft);
      editor.openPanel();
      editor.focus();
      if (restriction) editor.notify('Открыта копия для просмотра. ' + restriction, 'warning');
    } catch (error) { fail(error); }
  }

  $('single').onclick = () => {
    try {
      const draft = editor.getDraft();
      const output = editor.exportFormula('omml');
      const source = current(), revision = source?.revision, file = fileVersion();
      let prepared;
      try { prepared = prepareFormulaExport(output.tree); }
      catch (error) { return showSource(draft, error, false); }
      const preview = expression({ omml: output.text }, 'Формула');
      const option = prepared.writer && matrixChoice(preview, prepared.writer);
      const warnings = [...draft.warnings, ...output.warnings];
      if (prepared.warning) warnings.push(prepared.warning);
      function ensureCurrent() {
        const latest = editor.getDraft();
        if (latest.revision !== draft.revision || latest.context !== draft.context ||
            current() !== source || source?.revision !== revision || fileVersion() !== file) {
          throw Error('Формула или документ изменились. Откройте окно сохранения заново.');
        }
      }
      ask({
        heading: 'Формула из редактора',
        action: 'Сохранить DOCX',
        choice: option?.choice,
        content: option?.content ?? [preview, el('p', '', 'В файле будет одно уравнение. После открытия проверьте его в Word.')],
        warnings: option ? warnings.filter(line => line !== 'В матрице есть пустые ячейки.') : warnings,
        async accept(active) {
          function validate() {
            if (!active()) throw Error('Окно сохранения уже закрыто.');
            ensureCurrent();
          }
          validate();
          const writer = option?.choice.checked;
          const result = await saveDocx(writer ? 'Формула — LibreOffice.docx' : 'Формула.docx', () => {
            validate();
            return writer ? prepared.writer.bytes : prepared.bytes;
          }, validate);
          if (active()) editor.notify(result.message, result.verified ? 'success' : 'info');
        },
      });
    } catch (error) { fail(error); }
  };
  return {
    edit,
    expire() {
      if (binding) binding = { context: binding.context, expired: true };
      sync(editor.getDraft());
    },
  };
}
