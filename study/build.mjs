import { resolve } from 'node:path';
import { build } from 'esbuild';
import { mkdir, cp, copyFile, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { fontCredits } from '../scripts/font-credits.mjs';

const directory = specifier => fileURLToPath(new URL('.', import.meta.resolve(specifier)));
const mathlive = directory('mathlive/fonts.css');
const golos = directory('@fontsource-variable/golos-text');
const root = fileURLToPath(new URL('../', import.meta.url));
const out = root + 'study/dist/';

const text = async path => (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
const editor = await text(root + 'src/ui/index.html');
if (!editor.includes('src="app.js"') || !editor.includes('<body>') || editor.match(/<script\b/g)?.length !== 1) {
  throw Error('Check study integration with the new editor template.');
}

await mkdir(out + 'licenses', { recursive: true });
const [bundle] = await Promise.all([
  build({
    absWorkingDir: root, entryPoints: ['study/main.js', 'study/editor.js', 'study/summary.js'], outdir: out,
    target: 'es2022', bundle: true, minify: true, metafile: true, legalComments: 'eof',
    plugins: [{
      name: 'study-only',
      setup(builder) {
        builder.onLoad({ filter: /index\.html$/ }, () => ({ contents: editor, loader: 'text' }));
        // The study bundle has no clipboard transfer or saved output preferences.
        builder.onResolve({ filter: /^\.\/transfer\.js$/ }, ({ importer }) => {
          if (importer === resolve(root, 'src/ui/editor.js')) return { path: root + 'study/no-transfer.js' };
        });
      },
    }],
  }),
  ...['index.html', 'study.css', 'summary.html', 'summary.css'].map(async name => writeFile(out + name, await text(root + 'study/' + name))),
  writeFile(out + 'app.css', await text(root + 'src/ui/app.css')),
  cp(mathlive + 'fonts', out + 'fonts', { recursive: true }),
  copyFile(mathlive + 'mathlive-fonts.css', out + 'mathlive-fonts.css'),
  ...['latin', 'cyrillic'].map(part =>
    copyFile(golos + `files/golos-text-${part}-wght-normal.woff2`, out + `golos-${part}.woff2`)),
  copyFile(mathlive + 'LICENSE.txt', out + 'licenses/MathLive.txt'),
  copyFile(root + 'node_modules/@xmldom/xmldom/LICENSE', out + 'licenses/xmldom.txt'),
  copyFile(golos + 'LICENSE', out + 'licenses/Golos-OFL-1.1.txt'),
  writeFile(out + 'licenses/KaTeX.txt', fontCredits(mathlive + 'fonts')),
]);

// Fail the isolated build if a future app entry point pulls in additional panels.
for (const [name, input] of Object.entries(bundle.metafile.inputs)) {
  // The editor model uses this standalone tree visitor for warning text.
  // No clipboard adapter or imports from the visitor are allowed.
  if (name === 'src/clipboard/arguments.js' && input.imports.length === 0) continue;
  if (name === 'src/ui/transfer.js' || /^src\/(?!core\/|ui\/)/.test(name)) {
    throw Error('Unexpected study dependency: ' + name);
  }
}
