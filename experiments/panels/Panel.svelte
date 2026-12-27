<script>
  import { untrack } from 'svelte';
  let { initial, choose } = $props();
  let state = $state.raw(untrack(() => initial));
  let dialog;
  export function update(next) {
    state = next;
  }
</script>

<div id="field"></div>
<div id="warning" role="alert">{state.warning}</div>
<label>Формат результата
  <select value={state.target} onchange={event => choose(event.currentTarget.value)}>
    <option value="latex">LaTeX</option><option value="ascii">ASCII</option>
  </select>
</label>
<pre>{state.result}</pre>
<button type="button" aria-haspopup="dialog" aria-keyshortcuts="Alt+4" onclick={() => dialog.showModal()}>Структура формулы</button>
<dialog bind:this={dialog} aria-labelledby="title">
  <h2 id="title">Структура формулы</h2>
  <p>{state.description}</p>
  <form method="dialog"><button>Закрыть</button></form>
</dialog>
