import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { mkdir, cp, copyFile, readFile, readdir, writeFile } from 'node:fs/promises';
import { fontCredits } from './font-credits.mjs';

const directory = specifier => fileURLToPath(new URL('.', import.meta.resolve(specifier)));
const mathlive = directory('mathlive/fonts.css');
const golos = directory('@fontsource-variable/golos-text');
const root = fileURLToPath(new URL('../', import.meta.url));
const out = root + 'dist/';
const cache = root + 'word/.cache/build/';
const receipt = cache + 'word-exchange.build.json';
const worker = cache + 'word-exchange.js';
const sha256 = async path => createHash('sha256').update(await readFile(path)).digest('hex');

async function sourceHashes() {
  const names = ['package.json', 'package-lock.json', 'tsconfig.typecheck.json', 'scripts/build.mjs', 'scripts/font-credits.mjs'];
  async function collect(folder) {
    for (const entry of await readdir(root + folder, { withFileTypes: true })) {
      const name = folder + '/' + entry.name;
      if (entry.isDirectory()) await collect(name);
      else if (entry.isFile() && /\.(?:[cm]?[jt]s|[jt]sx|json|html|css)$/.test(name)) names.push(name);
      else if (entry.isSymbolicLink()) throw Error('В исходниках веб-сборки обнаружена ссылка.');
    }
  }
  await collect('src');
  return Object.fromEntries(await Promise.all(names.sort().map(async name => [name, await sha256(root + name)])));
}

function bundle(entry, outfile) {
  return build({
    absWorkingDir: root, entryPoints: [entry], outfile,
    platform: 'browser', format: 'iife', target: 'es2022',
    bundle: true, minify: true, legalComments: 'eof',
  });
}

await mkdir(out + 'licenses', { recursive: true });
await mkdir(cache, { recursive: true });
// Не разрешаем использовать остаток предыдущего запуска при сбое сборки.
await writeFile(receipt, '{"version":0}\n');
const sources = await sourceHashes();
await Promise.all([
  bundle('src/app.js', out + 'app.js'),
  bundle('src/word/exchange-entry.js', worker),
  cp(mathlive + 'fonts', out + 'fonts', { recursive: true }),
  copyFile(mathlive + 'mathlive-fonts.css', out + 'mathlive-fonts.css'),
  ...['latin', 'cyrillic'].map(part =>
    copyFile(golos + `files/golos-text-${part}-wght-normal.woff2`, out + `golos-${part}.woff2`)),
  // Git can check out templates with CRLF on Windows. Emit the same bytes
  // on every platform so release checksums do not depend on checkout settings.
  ...Object.entries({
    'index.html': ['ui/index.html'],
    'app.css': ['ui/app.css', 'docx/panel.css', 'library/library.css', 'word-tools/panel.css', 'files/files.css'],
  }).map(async ([name, paths]) => {
    const parts = await Promise.all(paths.map(path => readFile(root + 'src/' + path, 'utf8')));
    await writeFile(out + name, parts.join('\n').replaceAll('\r\n', '\n'));
  }),
  copyFile(mathlive + 'LICENSE.txt', out + 'licenses/MathLive.txt'),
  copyFile(root + 'node_modules/@xmldom/xmldom/LICENSE', out + 'licenses/xmldom.txt'),
  copyFile(root + 'node_modules/fflate/LICENSE', out + 'licenses/fflate.txt'),
  copyFile(golos + 'LICENSE', out + 'licenses/Golos-OFL-1.1.txt'),
  writeFile(out + 'licenses/KaTeX.txt', fontCredits(mathlive + 'fonts')),
]);
if (JSON.stringify(sources) !== JSON.stringify(await sourceHashes())) {
  throw Error('Исходники изменились во время сборки. Повторите npm run build.');
}
await writeFile(receipt, JSON.stringify({
  version: 1, sources, app: await sha256(out + 'app.js'), exchange: await sha256(worker),
}, null, 2) + '\n');
