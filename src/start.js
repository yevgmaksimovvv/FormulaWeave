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
  attachDocx(editor);
  installLibrary(editor);
  if (word) installWordTools(editor, word);
  installFormulaFiles(editor);
  installRecovery(editor, word);
  return editor;
}
