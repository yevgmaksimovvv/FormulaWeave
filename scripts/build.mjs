import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { mkdir, cp, copyFile, readFile, writeFile } from 'node:fs/promises';
import { fontCredits } from './font-credits.mjs';

const directory = specifier => fileURLToPath(new URL('.', import.meta.resolve(specifier)));
const mathlive = directory('mathlive/fonts.css');
const golos = directory('@fontsource-variable/golos-text');
const root = fileURLToPath(new URL('../', import.meta.url));
const out = root + 'dist/';

await mkdir(out + 'licenses', { recursive: true });
await Promise.all([
  build({
    absWorkingDir: root, entryPoints: ['src/app.js'], outfile: out + 'app.js',
    platform: 'browser', format: 'iife', target: 'es2022',
    bundle: true, minify: true, legalComments: 'eof',
  }),
  cp(mathlive + 'fonts', out + 'fonts', { recursive: true }),
  copyFile(mathlive + 'mathlive-fonts.css', out + 'mathlive-fonts.css'),
  ...['latin', 'cyrillic'].map(part =>
    copyFile(golos + `files/golos-text-${part}-wght-normal.woff2`, out + `golos-${part}.woff2`)),
  // Git can check out templates with CRLF on Windows. Emit the same bytes
  // on every platform so release checksums do not depend on checkout settings.
  ...['index.html', 'app.css'].map(async name => {
    const source = await readFile(root + 'src/ui/' + name, 'utf8');
    await writeFile(out + name, source.replaceAll('\r\n', '\n'));
  }),
  copyFile(mathlive + 'LICENSE.txt', out + 'licenses/MathLive.txt'),
  copyFile(root + 'node_modules/@xmldom/xmldom/LICENSE', out + 'licenses/xmldom.txt'),
  copyFile(golos + 'LICENSE', out + 'licenses/Golos-OFL-1.1.txt'),
  writeFile(out + 'licenses/KaTeX.txt', fontCredits(mathlive + 'fonts')),
]);
