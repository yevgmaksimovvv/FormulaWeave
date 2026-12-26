import { performance } from 'node:perf_hooks';
import { convertFormula, parseFormula, serializeFormula } from '../../src/core/index.js';

const sample = String.raw`\sum_{j=2}^{n}\frac{\sqrt{p_j^2+\beta}}{t-4}+\log_{13}\left(z+8\right)`;
const xml = convertFormula(sample, 'latex', 'omml').text;
const formats = ['latex', 'mathlive', 'mathml', 'omml', 'ascii', 'unicodemath'];

function measure(label, run) {
  for (let i = 0; i < 200; i++) run();
  const elapsed = [];
  for (let i = 0; i < 2500; i++) {
    const start = performance.now();
    run();
    elapsed.push(performance.now() - start);
  }
  elapsed.sort((a, b) => a - b);
  const percentile = portion => elapsed[Math.ceil(elapsed.length * portion) - 1].toFixed(3);
  console.log(`${label}    p50 ${percentile(0.5)} мс    p95 ${percentile(0.95)} мс`);
}

console.log(`Node ${process.version}    200 прогревочных и 2500 измеряемых вызовов`);
measure('LaTeX → MathML', () => convertFormula(sample, 'auto', 'mathml'));
measure('OMML → MathML', () => convertFormula(xml, 'auto', 'mathml'));
measure('LaTeX → все выходы', () => {
  const { tree } = parseFormula(sample);
  for (const format of formats) serializeFormula(tree, format);
});
