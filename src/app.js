import { createEditor } from './ui/editor.js';
import { installClipboard } from './clipboard/index.js';
import { installWord } from './word/index.js';
import { attachDocx } from './docx/panel.js';
import { installLibrary } from './library/index.js';
import { installWordTools } from './word-tools/panel.js';
import { installFormulaFiles } from './files/index.js';

// Each installed feature receives this instance. Document data stays in module scope.
export const editor = createEditor();
installClipboard(editor);
const word = installWord(editor);
attachDocx(editor);
installLibrary(editor);
if (word) installWordTools(editor, word);
installFormulaFiles(editor);
