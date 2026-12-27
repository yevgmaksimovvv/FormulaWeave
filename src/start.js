import { installHistory } from './ui/history.js';
import { installRecovery } from './ui/recovery.js';
import { createEditor } from './ui/editor.js';
import { installClipboard } from './clipboard/index.js';
import { attachDocx } from './docx/panel.js';
import { installLibrary } from './library/index.js';
import { installFormulaFiles } from './files/index.js';

// Keep the order of actions, panels and startup listeners identical in both hosts.
export function startEditor({ installWord, installWordTools } = {}) {
  const editor = createEditor();
  installClipboard(editor);
  const word = installWord?.(editor);
  const chooseDocx = attachDocx(editor, name => history.remember('docx', name));
  installLibrary(editor);
  if (word) installWordTools(editor, word);
  const chooseFormula = installFormulaFiles(editor, name => history.remember('formula', name));
  const recovery = installRecovery(editor, word);
  const history = installHistory(editor, recovery, { docx:chooseDocx, formula:chooseFormula });
  return editor;
}
