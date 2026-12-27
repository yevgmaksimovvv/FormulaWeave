import { readFileSync } from 'node:fs';
import { examples, office } from './cases.mjs';
import { checkSeries, xml } from './check.mjs';
import { save } from './common.mjs';
import { documentXml, makeSeries } from './docx.mjs';

// Independent reference for the two exports of this synthetic document.
// Only the text inside a known run changes. Keep the original argument boundaries.
const edits = [
  ['fraction','y-3','y-4'],
  ['sum','2','5'],
  ['padded','q','z'],
];

function inspect(stage,path) {
  const samples = edits.map(([id,from,to]) => {
    const {omml} = examples.find(item => item.id === id);
    if (!omml.includes('>' + from + '<')) throw Error('Unexpected fixture');
    return {id,omml:stage === 'after' ? omml.replace('>' + from + '<','>' + to + '<') : omml};
  });
  const bytes = stage === 'create' ? makeSeries(samples.map(item => item.omml)) : readFileSync(path);
  const content = documentXml(bytes);
  const rows = checkSeries(samples,content);
  // no-grid alone says nothing about which letters survived.
  const matrix = xml(content).getElementsByTagNameNS(office,'oMath')[2];
  const letters = Array.from(matrix.getElementsByTagNameNS(office,'t'),node => node.textContent)
    .join('').replace(/\s/gu,'');
  const matrixTextMatches = letters === (stage === 'after' ? 'pzr' : 'pqr');
  const intact = matrixTextMatches && rows.every(row => row.result === 'preserved');
  if (stage === 'create' && intact) save(path,bytes);
  console.log(JSON.stringify({stage,rows,matrixTextMatches}));
  if (!intact) process.exitCode = 1;
}

const [stage,path,...extra] = process.argv.slice(2);
if (!['create','before','after'].includes(stage) || !path || extra.length) {
  console.error('Usage: node bench/google-docs.mjs create|before|after file.docx');
  process.exitCode = 2;
} else {
  try {
    inspect(stage,path);
  } catch (error) {
    // Do not echo paths, document text or XML parser diagnostics.
    console.error(error.code === 'EEXIST' ? 'Choose a new file name.'
      : error.code === 'equation-count' ? 'Expected exactly three equations.'
      : 'Cannot process the synthetic DOCX.');
    process.exitCode = 2;
  }
}
