import { mkdir, cp, copyFile, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { fontCredits } from '../scripts/font-credits.mjs';
import { buildScripts } from './bundle.mjs';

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

await buildScripts(root, out, editor);
await mkdir(out + 'licenses', { recursive: true });
await Promise.all([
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
