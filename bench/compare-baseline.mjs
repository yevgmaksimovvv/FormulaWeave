import { readFileSync } from 'node:fs';
import { compare } from './baseline-report.mjs';

const files = process.argv.slice(2);
if (files.length !== 2) throw Error('Expected two baseline reports');
const [a,b] = files.map(file => JSON.parse(readFileSync(file, 'utf8')));
const result = compare(a,b);
console.log(JSON.stringify({ commit:a.environment.commit, runs:[a.id,b.id], result }, null, 2));
