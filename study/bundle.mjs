import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';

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
    // The tree visitor and input validators are standalone. Only esbuild's
    // injected stub may appear in their imports, even before tree shaking.
    if ((name === 'src/clipboard/arguments.js' || name === 'src/contracts/input.js')
        && input.imports.every(item => item.external && item.path === stub)) continue;
    if (name === 'src/ui/transfer.js' || /^src\/(?!core\/|ui\/)/.test(name)) {
      throw Error('Unexpected study dependency: ' + name);
    }
  }
  await mkdir(out, { recursive: true });
  await Promise.all(bundle.outputFiles.map(file => writeFile(file.path, file.contents)));
}
