import { installHistory } from './ui/history.js';
import { installRecovery } from './ui/recovery.js';
import { createEditor } from './ui/editor.js';
import { installClipboard } from './clipboard/index.js';
import { attachDocx } from './docx/panel.js';
import { installLibrary } from './library/index.js';
import { installFormulaFiles } from './files/index.js';

// Keep the order of actions, panels and startup listeners identical in both hosts.
export function startEditor({ installWord, installWordTools } = {}) {
  // Start loading the local variable glyphs while the editor mounts.
  // Leave fallback to CSS and never gate focus on the font promise.
  void document.fonts?.load('italic 16px KaTeX_Math', 'x').catch(() => {});
  const editor = createEditor();
  installClipboard(editor);
  const word = installWord?.(editor);
  // A file opened from the Windows shortcut also runs without a Word host.
  document.getElementById('word-guide').hidden = Boolean(word);
  const chooseDocx = attachDocx(editor, name => history.remember('docx', name));
  installLibrary(editor);
  if (word) installWordTools(editor, word);
  const chooseFormula = installFormulaFiles(editor, name => history.remember('formula', name));
  const recovery = installRecovery(editor, word);
  const history = installHistory(editor, recovery, { docx:chooseDocx, formula:chooseFormula });
  return editor;
}
