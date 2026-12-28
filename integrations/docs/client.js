import { createSession } from '../../src/session/index.js';
import { exportDraft } from '../../src/session/projection.js';
import { serializeFormula } from '../../src/core/index.js';

const byId = id => document.getElementById(id);
const editor = byId('editor');
const source = byId('source');
const status = byId('status');
const resume = byId('resume');
const warning = byId('warning');
const result = byId('result');
const preview = byId('preview');
const session = createSession();
const { window: windowId, document: documentId, target } = document.body.dataset;
const denied = 'Проверьте разрешения и верните курсор в исходный абзац той же вкладки и документа. Затем повторите проверку.';
let sequence = 0;
let pending = null;
let timer;
let closed = false;

const portable = byId('portable');
const incoming = byId('incoming');
const extracted = byId('extracted');
const apply = byId('apply');
const transferStatus = byId('transferStatus');
const prefix = 'FormulaWeave (исходник для правки) ⟦';
let reviewed = null;

function resetReview(message = '') {
  reviewed = null;
  apply.disabled = true;
  extracted.value = '';
  transferStatus.textContent = message;
}

function available() {
  return !closed && !editor.hidden && !document.hidden && pending === null;
}

incoming.oninput = () => resetReview();

byId('inspect').onclick = () => {
  if (!available()) return;
  resetReview();
  const record = incoming.value;
  if (!record.startsWith(prefix) || !record.endsWith('⟧') ||
      record.includes(prefix, prefix.length)) {
    transferStatus.textContent = 'Вставьте одну полную запись с пометкой FormulaWeave и скобками ⟦ ⟧.';
    return;
  }
  const value = record.slice(prefix.length, -1);
  extracted.value = value;
  if (value.length > source.maxLength) {
    transferStatus.textContent = 'Исходник длиннее 4096 знаков. Черновик сохранён в панели.';
    return;
  }
  try {
    const check = createSession();
    check.edit(value, false, 'auto');
    const { draft } = check.current;
    if (!value.trim() || !draft.ready || draft.source !== value) {
      transferStatus.textContent = draft.error || 'Проверьте исходник и повторите извлечение.';
      return;
    }
    transferStatus.textContent = ['Связи с формулой нет. Запись могли изменить вручную. Сверьте её с формулой до замены черновика.', ...draft.warnings].join(' ');
    reviewed = { record, value, previous:source.value };
    apply.disabled = false;
  } catch {
    transferStatus.textContent = 'Не удалось прочитать исходник. Черновик не изменился.';
  }
};

byId('apply').onclick = () => {
  if (!available() || !reviewed) return;
  if (reviewed.record !== incoming.value || reviewed.value !== extracted.value ||
      reviewed.previous !== source.value) {
    resetReview('Текст изменился. Извлеките исходник ещё раз.');
    return;
  }
  source.value = reviewed.value;
  render();
  source.focus();
  transferStatus.textContent = 'Черновик заменён. Документ не изменился.';
};

byId('cancel').onclick = () => {
  if (available()) resetReview('Черновик не изменился.');
};

function render() {
  resetReview();
  portable.value = '';
  result.textContent = '';
  preview.replaceChildren();
  warning.textContent = '';
  if (!source.value.trim()) {
    session.clear();
    return;
  }
  try {
    session.edit(source.value, false, 'auto');
    const { draft } = session.current;
    if (!draft.ready) {
      warning.textContent = [draft.error || 'Завершите ввод формулы.', ...draft.warnings].join(' ');
      return;
    }
    if (!source.value.includes(prefix)) portable.value = prefix + source.value + '⟧';
    const output = exportDraft(draft, 'latex');
    result.textContent = output.text;
    const math = serializeFormula(draft.tree, 'mathml');
    const node = new DOMParser().parseFromString(math.text, 'application/xml').documentElement;
    if (node.localName === 'math' && node.namespaceURI === 'http://www.w3.org/1998/Math/MathML') {
      preview.append(document.importNode(node, true));
    }
    if (!portable.value) {
      warning.textContent = 'В исходнике уже есть пометка FormulaWeave. Проверьте вложенную запись.';
      return;
    }
    warning.textContent = [...new Set([...output.warnings, ...math.warnings])].join(' ');
  } catch {
    warning.textContent = 'Проверьте запись. Исходный текст остался в поле.';
  }
}

source.oninput = event => {
  if (editor.hidden) return;
  resetReview();
  portable.value = '';
  if (!event.isComposing) render();
};
source.oncompositionend = () => {
  if (!editor.hidden && (!portable.value || source.value !== session.current.draft.source)) render();
};

byId('fraction').onclick = () => {
  if (editor.hidden) return;
  const start = source.selectionStart;
  const end = source.selectionEnd;
  const selected = source.value.slice(start, end);
  // A slash is a literal operator in LaTeX. Use the fraction command for
  // a new formula and for selections that contain LaTeX commands. Keep a
  // surrounding linear expression in its current dialect.
  const { draft } = session.current;
  if (/^\s*</.test(source.value) || ['mathml', 'omml'].includes(draft.format) || /\$|\\[()[\]]/.test(selected)) {
    warning.textContent = 'Для шаблона выделите математическую запись без внешних разделителей и XML.';
    return;
  }
  const latex = !source.value.trim() || draft.format === 'latex' ||
    (!draft.ready && /^[$\\]/.test(source.value.trim()));
  const template = latex ? '\\frac{' + (selected || 'a') + '}{b}' : '(' + (selected || 'a') + ')/(b)';
  if (source.value.length - (end - start) + template.length > source.maxLength) {
    warning.textContent = 'Для шаблона не хватает места. Сократите запись.';
    return;
  }
  source.setRangeText(template, start, end, 'end');
  const slot = start + (selected ? template.length - 2 : latex ? 6 : 1);
  source.focus();
  source.setSelectionRange(slot, slot + 1);
  render();
};

function settle() {
  clearTimeout(timer);
  pending = null;
  resume.setAttribute('aria-disabled', 'false');
}

function fold() {
  if (closed || (editor.hidden && pending === null)) return;
  settle();
  if (!editor.hidden) {
    session.select([source.selectionStart, source.selectionEnd, source.selectionDirection]);
  }
  resetReview();
  editor.hidden = true;
  resume.setAttribute('aria-expanded', 'false');
  resume.textContent = 'Вернуться к формуле';
  status.textContent = 'Редактор свёрнут. При возврате проверим документ, вкладку и абзац.';
}

resume.onclick = () => {
  if (closed || pending !== null || document.hidden) return;
  if (!editor.hidden) {
    fold();
    return;
  }
  const id = ++sequence;
  pending = id;
  resume.setAttribute('aria-disabled', 'true');
  status.textContent = 'Проверяем место ввода…';
  function fail() {
    if (pending !== id) return;
    settle();
    status.textContent = denied;
    resume.textContent = 'Повторить проверку';
  }
  function accept(reply) {
    if (pending !== id) return;
    if (document.hidden || reply?.ok !== true || reply.version !== 1 || reply.id !== id ||
        reply.windowId !== windowId || reply.documentId !== documentId || reply.target !== target) {
      fail();
      return;
    }
    settle();
    editor.hidden = false;
    resume.setAttribute('aria-expanded', 'true');
    resume.textContent = 'Свернуть';
    status.textContent = 'Черновик открыт. Кнопка «В текст» вернёт фокус документу.';
    const selection = session.current.selection;
    if (source.value !== session.current.draft.source || (!portable.value && source.value)) render();
    source.focus();
    if (selection) source.setSelectionRange(...selection);
  }
  if (!windowId || !documentId || !target) return fail();
  timer = setTimeout(fail, 15000);
  try {
    google.script.run.withFailureHandler(fail).withSuccessHandler(accept)
      .checkContext({ version: 1, id, windowId, documentId, target });
  } catch { fail(); }
};

byId('back').onclick = () => {
  fold();
  try { google.script.host.editor.focus(); }
  catch { status.textContent = 'Нажмите в исходном абзаце, чтобы продолжить ввод.'; }
};

byId('close').onclick = () => {
  fold();
  closed = true;
  try { google.script.host.close(); }
  catch {
    closed = false;
    status.textContent = 'Закройте панель крестиком в её заголовке.';
  }
};

window.addEventListener('blur', fold);
window.addEventListener('pagehide', fold);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) fold();
});
