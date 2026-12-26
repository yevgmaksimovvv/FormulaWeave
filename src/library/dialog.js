import {button, element, labelButton, preview} from './components.js';
import {cleanName, limits} from './catalog.js';
import {formats} from '../ui/model.js';

export function details(item) {
  const box = element('details', 'fw-original');
  const label = element('summary', '', 'Исходная запись · ' + formats[item.format]);
  const source = element('textarea');
  source.readOnly = true;
  source.rows = 3;
  source.spellcheck = false;
  source.value = item.source;
  source.setAttribute('aria-label', label.textContent);
  box.append(label, source);
  return box;
}

export function nameField(name = '') {
  const label = element('label', 'fw-name', 'Название');
  const input = element('input');
  input.type = 'text';
  input.placeholder = 'Например, Площадь круга';
  input.value = name;
  input.maxLength = limits.name;
  input.autocomplete = 'off';
  input.spellcheck = false;
  label.append(input);
  return {label, input, value:() => cleanName(input.value)};
}

export function savedFormula(item, data) {
  const block = element('div', 'fw-summary');
  block.append(preview(data.draft.tree), details(item));
  if (data.draft.warnings.length) {
    block.append(element('p', 'fw-caution', data.draft.warnings.join(' ')));
  }
  return block;
}

export function createDialog() {
  const dialog = element('dialog', 'fw-dialog');
  dialog.setAttribute('aria-labelledby', 'fw-title');
  const title = element('h2');
  title.id = 'fw-title';
  const header = element('header');
  const close = labelButton(button('', '', 'close'), 'Закрыть');
  header.append(title, close);
  const form = element('form');
  const body = element('div', 'fw-dialog-body');
  const feedback = element('p', 'fw-error');
  feedback.setAttribute('role', 'alert');
  const footer = element('div', 'fw-dialog-actions');
  const cancel = button('Отмена');
  const confirm = button('', 'primary');
  confirm.type = 'submit';
  footer.append(cancel, confirm);
  form.append(body, feedback, footer);
  dialog.append(header, form);
  document.body.append(dialog);

  // The host editor has capture-phase shortcuts. While this modal is open,
  // keep Escape and focus jumps in the modal, including from the name input.
  function intercept(event) {
    if (event.isComposing || !dialog.open) return;
    if (event.key === 'Escape' || event.altKey && /^Digit[1-4]$/.test(event.code)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape' && !confirm.disabled) dialog.close();
    }
  }
  close.onclick = cancel.onclick = () => dialog.close();
  dialog.onclose = () => {
    if (dialog.open) return;
    window.removeEventListener('keydown', intercept, true);
    body.replaceChildren();
    form.onsubmit = null;
  };

  function show({label, content, action, submit, focus, after}) {
    title.textContent = label;
    feedback.textContent = '';
    body.replaceChildren(...content);
    confirm.textContent = action || '';
    footer.hidden = !submit;
    form.onsubmit = async event => {
      event.preventDefault();
      if (!submit || confirm.disabled) return;
      close.disabled = cancel.disabled = confirm.disabled = true;
      feedback.textContent = '';
      try {
        await submit();
        dialog.close();
        after?.();
      } catch (error) {
        feedback.textContent = error.message || 'Не удалось сохранить изменение.';
        focus?.focus();
      } finally {
        close.disabled = cancel.disabled = confirm.disabled = false;
      }
    };
    if (!dialog.open) {
      window.addEventListener('keydown', intercept, true);
      dialog.showModal();
    }
    dialog.scrollTop = 0;
    (focus || close).focus();
  }
  return {show, close:() => dialog.close(), get open() {return dialog.open;}};
}
