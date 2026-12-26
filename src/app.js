import { createEditor } from './ui/editor.js';
import { installWord } from './word/index.js';

// Each installed feature receives this instance. Document data stays in module scope.
export const editor = createEditor();
installWord(editor);
