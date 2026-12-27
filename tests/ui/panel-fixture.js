import { createSession } from '../../src/session/index.js';
import { connectField } from '../../src/session/field.js';
import { mountMathField } from '../../src/ui/mathlive-field.js';
import { describe } from '../../src/ui/description.js';
import { prepareCopy } from '../../src/ui/model.js';

export function start(mountPanel) {
  const session = createSession();
  const root = document.querySelector('section');
  let target = 'latex';

  function snapshot() {
    const {draft} = session.current;
    const output = draft.ready ? prepareCopy(draft, target) : null;
    return {
      target, description:describe(draft.tree),
      warning:draft.error || output?.warnings.join(' ') || '',
      result:output?.text ?? 'Нет результата',
    };
  }
  function refresh() {
    const state = snapshot();
    field.describe(state.description);
    update(state);
  }
  const update = mountPanel(root, snapshot(), next => {
    target = next;
    refresh();
  });
  const field = mountMathField(root.querySelector('#field'), {
    atLimit:() => false, notify:message => { throw Error(message); },
  });
  connectField(session, field, refresh, refresh);
  refresh();
  // As in controls.js, capture before MathLive clears its keyboard selection.
  root.addEventListener('keydown', event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || root.querySelector('dialog').open) return;
    if (event.altKey && event.code === 'Digit4') {
      event.preventDefault();
      event.stopPropagation();
      root.querySelector('button').click();
    }
  }, true);
  field.focus();
  window.probe = {original:field.element, revision:() => session.revision};
}
