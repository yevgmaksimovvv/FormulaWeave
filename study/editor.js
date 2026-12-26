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
  if ((event.ctrlKey || event.metaKey) && ['KeyC', 'KeyX', 'KeyV'].includes(event.code)) block(event);
}, true);

// In a file: iframe MathLive 0.111.4 would call postMessage with origin "null".
// Mount its own keyboard here and avoid the cross-frame keyboard proxy.
delete window.mathVirtualKeyboard;
MathfieldElement.fontsDirectory = null;
MathfieldElement.soundsDirectory = null;
MathfieldElement.locale = 'ru';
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
