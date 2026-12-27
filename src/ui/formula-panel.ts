type Target = 'latex' | 'ascii';
type PanelState = Readonly<{
  target: Target;
  result: string;
  warning: string;
  description: string;
}>;

// One panel per editor document. Only the field adapter owns #field's children.
export function mountPanel(root: HTMLElement, initial: PanelState, choose: (target: Target) => void) {
  root.innerHTML = `
    <div id="field"></div>
    <div id="warning" role="alert"></div>
    <label>Формат результата
      <select><option value="latex">LaTeX</option><option value="ascii">ASCII</option></select>
    </label>
    <pre></pre>
    <button type="button" aria-haspopup="dialog" aria-keyshortcuts="Alt+4">Структура формулы</button>
    <dialog aria-labelledby="title">
      <h2 id="title">Структура формулы</h2>
      <p></p>
      <form method="dialog"><button>Закрыть</button></form>
    </dialog>`;
  const target = root.querySelector('select')!;
  const warning = root.querySelector<HTMLElement>('#warning')!;
  const result = root.querySelector('pre')!;
  const dialog = root.querySelector('dialog')!;
  const description = dialog.querySelector('p')!;

  target.onchange = () => {
    if (target.value === 'latex' || target.value === 'ascii') choose(target.value);
  };
  root.querySelector('button')!.onclick = () => dialog.showModal();

  function update(state: PanelState) {
    if (target.value !== state.target) target.value = state.target;
    if (warning.textContent !== state.warning) warning.textContent = state.warning;
    result.textContent = state.result;
    description.textContent = state.description;
  }
  update(initial);
  return update;
}
