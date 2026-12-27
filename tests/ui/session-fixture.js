import { createEditor } from '../../src/ui/editor.js';
import { installWord } from '../../src/word/index.js';
import { Channel, omml } from '../word/channel.js';

const editor = createEditor();
const webview = new Channel();
const word = installWord(editor, {webview});
window.test = {editor, webview, word, omml, original:document.querySelector('#editor')};
