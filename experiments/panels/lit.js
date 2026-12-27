import { html, render } from 'lit/html.js';

export function mountPanel(root, initial, choose) {
  const change = event => choose(event.currentTarget.value);
  const open = () => root.querySelector('dialog').showModal();
  function update(state) {
    render(html`
      <div id="field"></div>
      <div id="warning" role="alert">${state.warning}</div>
      <label>Формат результата
        <select .value=${state.target} @change=${change}>
          <option value="latex">LaTeX</option><option value="ascii">ASCII</option>
        </select>
      </label>
      <pre>${state.result}</pre>
      <button type="button" aria-haspopup="dialog" aria-keyshortcuts="Alt+4" @click=${open}>Структура формулы</button>
      <dialog aria-labelledby="title">
        <h2 id="title">Структура формулы</h2>
        <p>${state.description}</p>
        <form method="dialog"><button>Закрыть</button></form>
      </dialog>`, root);
  }
  update(initial);
  return update;
}
