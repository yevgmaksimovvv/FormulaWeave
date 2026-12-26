import { createEditor } from './ui/editor.js';
import { installClipboard } from './clipboard/index.js';
import { installWord } from './word/index.js';
import { attachDocx } from './docx/panel.js';
import { installLibrary } from './library/index.js';

// Each installed feature receives this instance. Document data stays in module scope.
export const editor = createEditor();
installClipboard(editor);
installWord(editor);
attachDocx(editor);
installLibrary(editor);
