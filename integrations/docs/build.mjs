import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

export function panel() {
  const local = file => new URL(file, import.meta.url);
  const read = file => readFileSync(local(file), 'utf8');
  const result = buildSync({
    absWorkingDir: fileURLToPath(local('../../')), entryPoints: ['integrations/docs/client.js'],
    bundle: true, write: false, metafile: true,
    format: 'iife', platform: 'browser', minify: true, target: 'es2022',
  });
  for (const path of Object.keys(result.metafile.inputs)) {
    if (path !== 'integrations/docs/client.js' && !/^(src\/(contracts|core|session|clipboard)|node_modules\/@xmldom\/xmldom)\//.test(path)) {
      throw Error('Unexpected panel dependency: ' + path);
    }
  }
  return {
    'Code.gs': read('Code.gs'), 'Panel.html': read('Panel.html'),
    'appsscript.json': read('appsscript.json'),
    'Client.html': '<script>' + result.outputFiles[0].text + '</script>',
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const files = panel();
  const root = fileURLToPath(new URL('../../.local/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'docs-panel-'));
  for (const [file, content] of Object.entries(files)) writeFileSync(join(dir, file), content, { flag: 'wx' });
  console.log(dir);
}
