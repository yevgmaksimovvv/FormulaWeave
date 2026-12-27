import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fontCredits } from './font-credits.mjs';
import { root, browser, word, cache, stamp, entries, digest, checkImports, sourceHashes, verify } from './web-build.mjs';

const directory = specifier => fileURLToPath(new URL('.', import.meta.resolve(specifier)));
const mathlive = directory('mathlive/fonts.css');
const golos = directory('@fontsource-variable/golos-text');

async function write(path, data) {
  const parents = [];
  for (let folder = dirname(path); folder !== dirname(root); folder = dirname(folder)) {
    if (folder === dirname(folder)) throw Error('Output outside project: ' + path);
    parents.unshift(folder);
  }
  for (const folder of parents) {
    await mkdir(folder, { recursive: true });
    if (!(await lstat(folder)).isDirectory()) throw Error('Expected directory: ' + folder);
  }
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1) throw Error('Expected regular file: ' + path);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await writeFile(path, data);
}

async function bundle([kind, [entry, output]]) {
  const { metafile, outputFiles } = await build({
    absWorkingDir: root, entryPoints: [entry], outfile: output,
    platform: 'browser', format: kind === 'processor' ? 'esm' : 'iife', target: 'es2022',
    bundle: true, minify: true, legalComments: 'eof', metafile: true, write: false,
  });
  const inputs = Object.keys(metafile.inputs).sort();
  checkImports(kind, inputs);
  if (outputFiles.length !== 1 || metafile.outputs[output].imports.length) throw Error('Expected a standalone script');
  const data = outputFiles[0].contents;
  await write(join(root, output), data);
  return [kind, { entry, output, inputs, bytes: data.length, sha256: digest(data) }];
}

async function template(...paths) {
  const parts = await Promise.all(paths.map(path => readFile(join(root, 'src', path), 'utf8')));
  return parts.join('\n').replaceAll('\r\n', '\n');
}

async function resources() {
  const fonts = await readFile(mathlive + 'mathlive-fonts.css');
  const names = [...fonts.toString().matchAll(/url\((fonts\/KaTeX_[a-zA-Z0-9-]+\.woff2)\)/g)].map(m => m[1]);
  if (new Set(names).size !== 20) throw Error('Check MathLive font list');
  return {
    'index.html': await template('ui/index.html'),
    'mathlive-fonts.css': fonts,
    ...Object.fromEntries(await Promise.all(names.map(async name => [name, await readFile(mathlive + name)]))),
    'golos-latin.woff2': await readFile(golos + 'files/golos-text-latin-wght-normal.woff2'),
    'golos-cyrillic.woff2': await readFile(golos + 'files/golos-text-cyrillic-wght-normal.woff2'),
    'licenses/MathLive.txt': await readFile(mathlive + 'LICENSE.txt'),
    'licenses/xmldom.txt': await readFile(root + 'node_modules/@xmldom/xmldom/LICENSE'),
    'licenses/fflate.txt': await readFile(root + 'node_modules/fflate/LICENSE'),
    'licenses/Golos-OFL-1.1.txt': await readFile(golos + 'LICENSE'),
    'licenses/KaTeX.txt': fontCredits(mathlive + 'fonts'),
  };
}

async function editor(folder, script, shared, extra = []) {
  const css = await template('ui/app.css', 'docx/panel.css', 'library/library.css', ...extra, 'files/files.css');
  const files = { 'app.js': script.sha256 };
  for (const [name, data] of Object.entries({ ...shared, 'app.css': css })) {
    await write(join(folder, name), data);
    files[name] = digest(data);
  }
  return files;
}

const receipt = join(cache, stamp);
const incomplete = '{"version":0}\n';
await write(receipt, incomplete);
const sources = await sourceHashes();
const scripts = Object.fromEntries(await Promise.all(Object.entries(entries).map(bundle)));
const shared = await resources();
const files = {
  browser: await editor(browser, scripts.browser, shared),
  word: await editor(word, scripts.word, shared, ['word-tools/panel.css']),
};
const manifest = { version: 2, portable: 'browser', sources, scripts, files };
await verify({ manifest });
await write(receipt, JSON.stringify(manifest, null, 2) + '\n');
