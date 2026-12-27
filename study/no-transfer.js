export function attachTransfer() {
  return { copy() {}, getTarget: () => 'word', forCopy: () => ({ warnings: [] }) };
}

// esbuild substitutes these references in the study bundle, including MathLive.
// No changes to the browser's objects or to the regular editor.
const clipboard = {
  async readText() { return ''; },
  async read() { return []; },
  async writeText() {},
  async write() {},
};
const execCommand = () => false;
export { clipboard as 'navigator.clipboard', execCommand as 'document.execCommand' };
