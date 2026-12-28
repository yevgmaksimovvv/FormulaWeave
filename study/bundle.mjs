import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';

// The study uses only the local editing session. Review any new module
// before including it, even when esbuild would remove its unused exports.
const sessionFiles = new Set([
  'src/session/appearance.js', 'src/session/dialect.js', 'src/session/draft.js',
  'src/session/field.js', 'src/session/index.js', 'src/session/projection.js',
  'src/session/reorder.js', 'src/session/matrix.js', 'src/session/units.js',
  // Pure range scanner. Only core notation and limits, no file access.
  'src/files/environments.js', 'src/source/snapshot.js',
]);

export async function buildScripts(root, out, editor) {
  const stub = resolve(root, 'study/no-transfer.js');
  const bundle = await build({
    absWorkingDir: root, entryPoints: ['study/main.js', 'study/editor.js', 'study/summary.js'], outdir: out,
    target: 'es2022', bundle: true, minify: true, metafile: true, legalComments: 'eof', write: false,
    inject: [stub],
    plugins: [{
      name: 'study-only',
      setup(builder) {
        builder.onLoad({ filter: /index\.html$/ }, () => ({ contents: editor, loader: 'text' }));
        // The study bundle has no clipboard transfer or saved output preferences.
        builder.onResolve({ filter: /^\.\/transfer\.js$/ }, ({ importer }) => {
          if (importer === resolve(root, 'src/ui/editor.js')) return { path: stub };
        });
      },
    }],
  });

  // Check every entry point before replacing even one file in a previous kit.
  for (const [name, input] of Object.entries(bundle.metafile.inputs)) {
    if (sessionFiles.has(name)) {
      for (const { path, external } of input.imports) {
        if (external && path === stub) continue;
        if (!external && (sessionFiles.has(path) || path.startsWith('src/core/') || path === 'src/contracts/input.js')) continue;
        throw Error('Unexpected study dependency: ' + path + ' from ' + name);
      }
      continue;
    }
    // The standalone validators may import only esbuild's injected stub.
    if (name === 'src/contracts/input.js'
        && input.imports.every(item => item.external && item.path === stub)) continue;
    if (name === 'src/ui/transfer.js' || /^src\/(?!core\/|ui\/)/.test(name)) {
      throw Error('Unexpected study dependency: ' + name);
    }
  }
  await mkdir(out, { recursive: true });
  await Promise.all(bundle.outputFiles.map(file => writeFile(file.path, file.contents)));
}
