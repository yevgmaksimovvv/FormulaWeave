import { mount, flushSync } from 'svelte';
import Panel from './Panel.svelte';

export function mountPanel(root, initial, choose) {
  const panel = mount(Panel, {target:root, props:{initial, choose}});
  flushSync();
  return state => flushSync(() => panel.update(state));
}
