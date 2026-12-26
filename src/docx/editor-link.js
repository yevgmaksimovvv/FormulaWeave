import { parseFormula, serializeFormula } from '../core/index.js';
import { checkedOMML, formulaDocx } from './sample.js';
import { inspectTree } from '../ui/model.js';
import { el } from './panel-view.js';
import { comparison, expression, position, title } from './results.js';
import { saveDocx } from './save.js';

export function createDialog($) {
  const dialog = $('dialog');
  $('cancel').onclick = $('cancel-x').onclick = () => dialog.close();
  return function ask({ heading, action, content, accept, cancel, warnings = [] }) {
    const body = $('dialog-body');
    const error = $('dialog-error');
    const confirm = $('confirm');
    body.replaceChildren(...content);
    for (const warning of new Set(warnings)) body.append(el('p', 'dw-warning', warning));
    $('dialog-title').textContent = heading;
    error.hidden = true;
    confirm.textContent = action;
    let busy = false;
    function setBusy(value) {
      busy = value;
      confirm.disabled = $('cancel').disabled = $('cancel-x').disabled = value;
    }
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    dialog.onclose = () => {
      if (dialog.returnValue !== 'confirmed') cancel?.();
      body.replaceChildren();
      confirm.onclick = dialog.onclose = null;
    };
    confirm.onclick = async () => {
      setBusy(true);
      try {
        await accept();
        dialog.close('confirmed');
      } catch (problem) {
        if (problem.name === 'AbortError') return;
        error.textContent = problem instanceof DOMException ? 'Не удалось сохранить файл. Выберите доступную папку.' : problem.message;
        error.hidden = false;
      } finally {
        setBusy(false);
      }
    };
    dialog.returnValue = '';
    dialog.showModal();
    $('cancel').focus();
  };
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

export function linkEditor(editor, { $, ask, current, onApply, pending, fail }) {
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
  function returnToDocument() {
    editor.openPanel('docx');
    try {
      const draft = editor.getDraft();
      const target = binding;
      if (!target || target.expired) throw Error(stale);
      verify(target, draft);
      const { doc, hit, scope } = target;
      if (!target.writable || JSON.stringify(draft.tree) === target.original) {
        $('rows').querySelector(`[data-id="${hit.objectId}"] .dw-edit`)?.focus();
        if (!target.writable) editor.notify('Изменения не внесены. ' + target.restriction, 'warning');
        return;
      }
      const output = editor.exportFormula('omml');
      let omml;
      try { omml = checkedOMML(output.tree); }
      catch (error) { return showSource(draft, error, true); }
      const plan = doc.plan([{ target: hit, scope, omml }]);
      const fragment = scope === 'fragment';
      const compare = el('div', 'dw-comparison');
      compare.append(...comparison(plan.changes[0]));
      const notes = [...draft.warnings, ...output.warnings, ...plan.warnings];
      if (pending()) notes.push('Применится только эта правка. Отметки в списке поиска будут сняты.');
      ask({
        heading: fragment ? 'Замена фрагмента' : 'Замена формулы',
        action: fragment ? 'Заменить фрагмент' : 'Заменить формулу',
        content: [el('p', '', `${title(hit)} · ${position(hit)}`), compare, el('p', 'dw-context', hit.context)],
        warnings: notes,
        accept() {
          const latest = editor.getDraft();
          verify(target, latest);
          if (latest.revision !== draft.revision) throw Error('Черновик изменился. Сравните формулы ещё раз.');
          onApply(plan);
          binding = null;
          sync(latest);
        },
        cancel() { editor.openPanel(); editor.focus(); },
      });
    } catch (error) { fail(error); }
  }
  function edit(hit, scope) {
    const doc = current();
    const context = 'docx-' + (++serial);
    const restriction = scope === 'fragment' ? hit.fragmentRestriction : hit.formulaRestriction;
    try {
      editor.setDraft(scope === 'fragment' ? hit.fragmentOmml : hit.omml, 'omml', { context });
      const draft = editor.getDraft();
      binding = { doc, hit, context, scope, revision: doc.revision, writable: !restriction, restriction,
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
      let bytes;
      try { bytes = formulaDocx(output.tree); }
      catch (error) { return showSource(draft, error, false); }
      ask({
        heading: 'Формула из редактора',
        action: 'Сохранить DOCX',
        content: [expression({ omml: output.text }, 'Формула'),
          el('p', '', 'В новом файле будет одно редактируемое уравнение Word.')],
        warnings: [...draft.warnings, ...output.warnings],
        async accept() {
          const result = await saveDocx('Формула.docx', () => {
            if (editor.getDraft().revision !== draft.revision) throw Error('Формула изменилась. Проверьте её заново.');
            return bytes;
          });
          editor.notify(result.message, result.verified ? 'success' : 'info');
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
