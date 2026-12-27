import { localAdapter } from './hosts/local.js';
import { startEditor } from './start.js';

export const documentAdapter = localAdapter();
export const editor = startEditor();
