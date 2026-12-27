import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { verify, browser, digest } from '../../scripts/web-build.mjs';

const out = resolve('bench/.local/index');
const binary = join(out, 'scan.wasm');
const js = name => readFile(name, 'utf8');
const read = name => js('src/docx/' + name);
const before = await verify();
await mkdir(out, { recursive: true });
const rust = execFileSync('rustc', ['--version'], { encoding: 'utf8' }).trim();
const start = performance.now();
execFileSync('rustc', ['--edition=2021', '--crate-type=cdylib', '--target=wasm32-unknown-unknown',
  '-C', 'opt-level=3', '-C', 'panic=abort', '-C', 'strip=symbols',
  'experiments/index/scan.rs', '-o', binary], { stdio: 'inherit' });
const rustMs = performance.now() - start;
const wasm = await readFile(binary);
console.log(JSON.stringify({ type: 'rust', rust, rustMs, bytes: wasm.length, sha256: digest(wasm) }));

const wrapper = await js('experiments/index/adapter.js');
const xml = await read('xml.js');
const entry = await read('processor-entry.js');
const target = 'const tags = scan(text, budget);';
const reply = 'self.postMessage({ id, result }, transfer);';
assert.equal(xml.split(target).length, 2);
assert.equal(entry.split(reply).length, 2);
const common = {
  bundle: true, minify: true, target: 'es2022', write: false,
  platform: 'browser', legalComments: 'eof', metafile: true,
};
async function compile(args) {
  const built = await build({ ...common, ...args });
  assert.equal(built.outputFiles.length, 1);
  assert.ok(Object.values(built.metafile.outputs).every(o => o.imports.length === 0));
  return built.outputFiles[0].contents;
}
for (const engine of ['js', 'wasm']) {
  const folder = join(out, engine);
  await cp(browser, folder, { recursive: true });
  const html = await js(join(folder, 'index.html'));
  // Both lab pages allow Wasm compilation. No edits to dist, the Word view or its CSP.
  const policy = "script-src 'self';";
  assert.ok(html.includes(policy));
  await writeFile(join(folder, 'index.html'), html.replace(policy, "script-src 'self' 'wasm-unsafe-eval';"));

  const original = engine === 'js' ? 'scan' : 'undefined';
  const unit = 'const WASM_BYTES = ' + JSON.stringify(engine === 'js' ? '' : wasm.toString('base64')) + ';\n';
  const index = {
    name: 'measured-index',
    setup(api) {
      api.onLoad({ filter: /[\\/]src[\\/]docx[\\/]xml\.js$/ }, () => ({
        contents: unit + wrapper + '\n' + xml.replace(target,
          'const tags = measured(text, budget, limits, ' + original + ');'),
      }));
      api.onLoad({ filter: /[\\/]src[\\/]docx[\\/]processor-entry\.js$/ }, () => ({
        contents: "import { indexReport } from './xml.js';\n" + entry.replace(reply,
          "if (command.type === 'export') self.postMessage({ indexReport: indexReport() });\n    " + reply),
      }));
    },
  };
  const started = performance.now();
  const processor = await compile({
    entryPoints: ['src/docx/processor-entry.js'], format: 'iife', plugins: [index],
  });
  const embed = {
    name: 'standalone-worker',
    setup(api) {
      api.onLoad({ filter: /[\\/]docx[\\/]worker-source\.js$/ }, () => ({
        contents: 'export default ' + JSON.stringify(new TextDecoder().decode(processor)),
      }));
    },
  };
  const app = await compile({ entryPoints: ['src/app.js'], format: 'iife', plugins: [embed] });
  const buildMs = performance.now() - started;
  await writeFile(join(folder, 'app.js'), app);
  const service = await compile({
    format: 'esm', plugins: [index], stdin: {
      resolveDir: process.cwd(),
      contents: "export { createDocxService, openDocx } from './src/docx/processor-entry.js';\n" +
        "export { parseXml, indexReport } from './src/docx/xml.js';",
    },
  });
  await writeFile(join(folder, 'service.mjs'), service);
  console.log(JSON.stringify({ type: 'build', engine, buildMs, appBytes: app.length, sha256: digest(app),
    workerBytes: processor.length, workerSha256: digest(processor) }));
}
assert.deepEqual(await verify(), before);
