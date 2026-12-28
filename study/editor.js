import { MathfieldElement } from 'mathlive';
import { parseFormula } from '../src/core/index.js';
import { createEditor } from '../src/ui/editor.js';

function block(event) {
  event.preventDefault();
  event.stopImmediatePropagation();
}
for (const type of ['copy', 'cut', 'paste', 'dragover', 'drop']) {
  window.addEventListener(type, block, true);
}
window.addEventListener('keydown', event => {
  const { code, key, ctrlKey, metaKey, shiftKey } = event;
  const dedicated = ['Paste', 'Copy', 'Cut'];
  if (dedicated.includes(code) || dedicated.includes(key)
      || ((ctrlKey || metaKey) && (['KeyC', 'KeyX', 'KeyV', 'Insert'].includes(code) || /^[cxv]$/i.test(key)))
      || (shiftKey && ['Insert', 'Delete'].includes(code))) block(event);
}, true);

function restrictCommands(target) {
  const execute = target.executeCommand.bind(target);
  target.executeCommand = (...args) => {
    // MathLive accepts selectors, command tuples and performWithFeedback wrappers.
    const command = args.length === 1 ? args[0] : args;
    if (/^(?:performwithfeedback[(,]\s*['"]?)*(?:pastefrom|copyto|cutto)clipboard\b/i
      .test(String(command).trim().replaceAll('-', ''))) return false;
    return execute(...args);
  };
}

// In a file: iframe MathLive 0.111.4 would call postMessage with origin "null".
// Mount its own keyboard here and avoid the cross-frame keyboard proxy.
delete window.mathVirtualKeyboard;
MathfieldElement.fontsDirectory = null;
MathfieldElement.soundsDirectory = null;
MathfieldElement.locale = 'ru';
// Re-entering the iframe by Tab looks like switching browser tabs to MathLive.
// Its delayed focus restoration can steal focus back from a study button.
MathfieldElement.restoreFocusWhenDocumentFocused = false;
const field = new MathfieldElement({ mathVirtualKeyboardPolicy: 'sandboxed' });

function comparison() {
  document.body.innerHTML = `<main class="paper canvas" aria-label="MathLive">
    <h1 class="sr-only">Ввод формулы в MathLive</h1><div class="stage"><div id="field"></div></div></main>`;
  field.id = 'editor';
  field.setAttribute('aria-label', 'Формула');
  document.getElementById('field').append(field);
  field.menuItems = [];
  field.smartFence = true;
  function getDraft() {
    try {
      return { ...parseFormula(field.value, 'mathlive'), ready: !field.errors.length };
    } catch {
      return { ready: false };
    }
  }
  return {
    getDraft, focus() {
      HTMLElement.prototype.focus.call(field);
      if (!field.hasFocus()) field.focus();
    },
    onChange(listener) {
      for (const type of ['input', 'keyup']) field.addEventListener(type, () => listener(getDraft()));
    },
  };
}

function formulaWeave() {
  const { getDraft, focus, onChange } = createEditor();
  // Keep the fixed study task free of unit templates.
  document.getElementById('unit').hidden = true;
  // Keep the fixed study task free of worked transformation examples.
  document.getElementById('transformations').hidden = true;
  // Normal editor examples would teach a solution before the first attempt.
  const input = document.getElementById('source');
  const hideExample = () => input.removeAttribute('placeholder');
  hideExample();
  new MutationObserver(hideExample).observe(input, { attributes: true, attributeFilter: ['placeholder'] });
  const title = document.querySelector('.titlebar h1');
  title.className = 'sr-only';
  document.querySelector('main').prepend(title);
  document.querySelector('.tool-actions').prepend(document.querySelector('.history'));
  let quick = false;
  document.addEventListener('focusin', event => { quick = event.target === input; });
  return { getDraft, focus: () => quick ? input.focus() : focus(), onChange };
}

window.studyEditor = document.body.dataset.method === 'mathlive' ? comparison() : formulaWeave();
const activeField = document.getElementById('editor');
restrictCommands(activeField);
window.mathVirtualKeyboard.editToolbar = 'none';
restrictCommands(window.mathVirtualKeyboard);
