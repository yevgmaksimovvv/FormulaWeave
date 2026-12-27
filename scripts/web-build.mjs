import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { build } from 'esbuild';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const cache = join(root, 'word/.cache/build');
export const browser = join(root, 'dist');
export const word = join(cache, 'web');
export const stamp = 'word-exchange.build.json';
export const entries = {
  browser: ['src/app.js', 'dist/app.js'],
  word: ['src/word/app.js', 'word/.cache/build/web/app.js'],
  exchange: ['src/word/exchange-entry.js', 'word/.cache/build/word-exchange.js'],
  processor: ['src/docx/processor-entry.js', 'word/.cache/build/docx-processor.mjs'],
};
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function bytes(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || !stat.size || stat.size > 4 * 1024 * 1024) throw Error('Invalid file: ' + path);
  return readFile(path);
}

async function list(folder, prefix = '') {
  if (!(await lstat(folder)).isDirectory()) throw Error('Expected directory: ' + folder);
  const names = [];
  for (const item of await readdir(folder, { withFileTypes: true })) {
    const name = prefix + item.name;
    if (item.isDirectory()) names.push(...await list(join(folder, item.name), name + '/'));
    else if (item.isFile()) names.push(name);
    else throw Error('Unexpected link or device: ' + name);
  }
  return names.sort();
}

export async function sourceHashes() {
  const names = ['package.json', 'package-lock.json', 'tsconfig.typecheck.json',
    'scripts/build.mjs', 'scripts/web-build.mjs', 'scripts/check-build.mjs', 'scripts/font-credits.mjs',
    ...await list(join(root, 'src'), 'src/')];
  return Object.fromEntries(await Promise.all(names.sort().map(async name =>
    [name, digest(await readFile(join(root, name)))])));
}

export function checkImports(kind, inputs) {
  const [entry] = entries[kind];
  if (!Array.isArray(inputs) || !inputs.includes(entry)) throw Error('Missing entry: ' + entry);
  for (const name of inputs) {
    if (!/^(src|node_modules)\//.test(name) ||
        (kind !== 'word' && kind !== 'exchange' && /^src\/word(-tools)?\//.test(name)) ||
        (kind !== 'exchange' && name.startsWith('src/word/exchange')) ||
        (['exchange', 'processor'].includes(kind) && /^(node_modules\/mathlive\/|src\/(word-tools\/|ui\/editor\.|docx\/panel\.))/.test(name))) {
      throw Error('Unexpected dependency in ' + kind + ': ' + name);
    }
  }
}

export async function compile(kind, format = kind === 'processor' ? 'esm' : 'iife') {
  const [entry, output] = entries[kind];
  // Embed a standalone classic Worker from the same entry. No relative Worker
  // URL (file: documents have opaque origins), runtime import or extra ZIP file.
  const plugins = [];
  if (kind === 'browser' || kind === 'word') {
    const { data } = await compile('processor', 'iife');
    plugins.push({
      name: 'local-docx',
      setup(api) {
        api.onLoad({ filter: /[\\/]docx[\\/]worker-source\.js$/ }, () => ({
          contents: 'export default ' + JSON.stringify(new TextDecoder().decode(data)),
        }));
      },
    });
  }
  const { metafile, outputFiles } = await build({
    plugins,
    absWorkingDir: root, entryPoints: [entry], outfile: output,
    platform: 'browser', format, target: 'es2022',
    bundle: true, minify: true, legalComments: 'eof', metafile: true, write: false,
  });
  const inputs = Object.keys(metafile.inputs).sort();
  checkImports(kind, inputs);
  if (outputFiles.length !== 1 || metafile.outputs[output].imports.length) throw Error('Expected a standalone script');
  return { data: outputFiles[0].contents, inputs };
}

const resources = [
  'index.html', 'app.css', 'app.js', 'mathlive-fonts.css', 'golos-cyrillic.woff2', 'golos-latin.woff2',
  'licenses/MathLive.txt', 'licenses/KaTeX.txt', 'licenses/Golos-OFL-1.1.txt', 'licenses/xmldom.txt', 'licenses/fflate.txt',
];

async function checkFolder(folder, expected) {
  const names = await list(folder);
  const fonts = names.filter(name => /^fonts\/KaTeX_[a-zA-Z0-9-]+\.woff2$/.test(name));
  if (fonts.length !== 20 || !isDeepStrictEqual(names, [...resources, ...fonts].sort()) ||
      !isDeepStrictEqual(names, Object.keys(expected).sort())) throw Error('File list mismatch: ' + folder);
  for (const name of names) {
    if (digest(await bytes(join(folder, name))) !== expected[name]) throw Error('File mismatch: ' + name);
  }
}

// Paths come from the build layout or the caller, never from the receipt.
export async function verify({ manifest, web = word, exchange = join(cache, 'word-exchange.js'),
  site = browser, processor = join(cache, 'docx-processor.mjs') } = {}) {
  const receipt = manifest ?? JSON.parse(await bytes(join(dirname(exchange), stamp)));
  const { sources, files, scripts } = receipt;
  if (receipt.version !== 2 || receipt.portable !== 'browser' ||
      !isDeepStrictEqual(sources, await sourceHashes()) ||
      !isDeepStrictEqual(Object.keys(scripts).sort(), Object.keys(entries).sort())) throw Error('Outdated build');
  const locations = { browser: join(site, 'app.js'), word: join(web, 'app.js'), exchange, processor };
  for (const [kind, [entry, output]] of Object.entries(entries)) {
    const script = scripts[kind];
    const data = await bytes(locations[kind]);
    if (script.entry !== entry || script.output !== output || script.bytes !== data.length ||
        script.sha256 !== digest(data)) throw Error('Script mismatch: ' + kind);
    checkImports(kind, script.inputs);
  }
  if (scripts.browser.sha256 === scripts.word.sha256) throw Error('Expected distinct editor scripts');
  for (const [kind, path] of Object.entries({ browser: site, word: web })) {
    await checkFolder(path, files[kind]);
    if (files[kind]['app.js'] !== scripts[kind].sha256) throw Error('Editor mismatch: ' + kind);
  }
  for (const name of Object.keys(files.browser)) {
    if (name !== 'app.js' && name !== 'app.css' && files.browser[name] !== files.word[name]) {
      throw Error('Shared resource mismatch: ' + name);
    }
  }
  await Promise.all(Object.keys(entries).map(async kind => {
    const { data, inputs } = await compile(kind);
    if (!isDeepStrictEqual(scripts[kind].inputs, inputs)) throw Error('Input list mismatch: ' + kind);
    if (scripts[kind].sha256 !== digest(data)) throw Error('Rebuilt script mismatch: ' + kind);
  }));
  return receipt;
}
