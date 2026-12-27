import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { check, graph, sources, checkExceptions } from './boundaries.mjs';

const path = 'scripts/legacy-imports.json';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });

try {
  const exceptions = JSON.parse(readFileSync(path, 'utf8'));
  const index = process.argv.indexOf('--base');
  if (index !== -1) {
    const base = process.argv[index + 1];
    if (!/^[\da-f]{40}$/.test(base)) throw Error('Для --base нужен полный SHA.');
    // The list does not exist before #116. A missing commit must still fail CI.
    if (git('ls-tree', '--name-only', base, '--', path).trim()) {
      checkExceptions(exceptions, JSON.parse(git('show', base + ':' + path)));
    }
  }
  const edges = check(sources(), exceptions);
  if (process.argv.includes('--imports')) {
    for (const { location, target, issue } of edges) {
      console.log(location + ' → ' + target + (issue ? ' (#' + issue + ')' : ''));
    }
  } else console.log(graph(edges));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
