import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { compile } from 'svelte/compiler';
import { buildPanel, dom, launch, runPanel } from '../../tests/ui/panel.mjs';

const plugin = {
  name:'svelte',
  setup(build) {
    build.onLoad({filter:/\.svelte$/}, async ({path}) => {
      const {js,warnings} = compile(await readFile(path,'utf8'), {filename:path, generate:'client', dev:false});
      assert.deepEqual(warnings.map(w => w.message), []);
      return {contents:js.code};
    });
  },
};

const rounds = 12;
const panels = {
  dom:await buildPanel('dom', dom),
  lit:await buildPanel('lit', 'experiments/panels/lit.js'),
  svelte:await buildPanel('svelte', 'experiments/panels/svelte.js', [plugin]),
};
const browser = await launch();
const report = {node:process.version, platform:process.platform, chromium:browser.version(), checks:{}, samples:[], summary:{}};
try {
  const names = Object.keys(panels);
  for (const [name,panel] of Object.entries(panels)) {
    const {checks} = await runPanel(browser, panel, true);
    report.checks[name] = checks;
    assert.deepEqual(checks, report.checks.dom);
  }
  for (let round = 0; round < rounds; round++) {
    for (const name of names) {
      const {timings} = await runPanel(browser, panels[name]);
      report.samples.push({round,name,...timings});
    }
    names.push(names.shift());
  }
} finally { await browser.close(); }

for (const [name,panel] of Object.entries(panels)) {
  const samples = report.samples.filter(sample => sample.name === name);
  const bytes = await readFile(join(panel.folder,'panel.js'));
  const line = {bytes:panel.bytes, gzip:gzipSync(bytes, {level:9}).length};
  for (const metric of ['openMs','keyMs']) {
    const sorted = samples.map(sample => sample[metric]).sort((a,b) => a-b);
    const mid = sorted.length / 2;
    line[metric+'Median'] = +((sorted[mid-1]+sorted[mid])/2).toFixed(1);
    line[metric+'Max'] = +sorted.at(-1).toFixed(1);
  }
  report.summary[name] = line;
}
console.table(report.summary);
await writeFile('.cache/panels.json', JSON.stringify(report,null,2)+'\n');
