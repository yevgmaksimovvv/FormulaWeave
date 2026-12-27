import { startEditor } from '../start.js';
import { installWord } from './index.js';
import { installWordTools } from '../word-tools/panel.js';

export const editor = startEditor({ installWord, installWordTools });
