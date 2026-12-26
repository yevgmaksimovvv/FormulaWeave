import { readFileSync } from 'node:fs';
import { latexToOmml } from '@quirekit/math-omml';
import { ommlToLatex } from 'dwml-ts';
import { convertFormula } from '../src/core/index.js';
import { examples, implicit, stacked, unknown } from './cases.mjs';
import { checkLatex, checkOffice, checkSeries } from './check.mjs';
import { environment, options, report, rotate, save, stats, version } from './common.mjs';
import { asDocument, documentXml, makeSeries, pandoc } from './docx.mjs';

const args = options(500,{pandoc:{type:'string'},series:{type:'string'},create:{type:'string'}});
const data = {environment:environment(), summary:{}, warmup:60, samples:{}, batchMs:{}};
data.environment.quirekit = version('./node_modules/@quirekit/math-omml');
data.environment.dwml = version('./node_modules/dwml-ts');
data.environment.pandoc = args.pandoc
  ? pandoc(args.pandoc,['--version']).bytes.toString().split(/\r?\n/)[0] : null;

const readers = [...examples,implicit];
const methods = [
  {name:'latex/FormulaWeave',cases:examples,run:s => convertFormula(s.latex,'latex','omml')},
  {name:'latex/QuireKit',cases:examples,run:s => {
    const q = latexToOmml(s.latex,{display:false});
    return q.ok ? {text:q.xml,warnings:q.losses} : {text:'',warnings:[q.diagnostic]};
  }},
  {name:'omml/FormulaWeave',cases:readers,run:s => convertFormula(s.omml,'omml','latex')},
  {name:'omml/dwml-ts',cases:readers,run:s => {
    const warnings = [];
    const text = ommlToLatex(s.omml,{exact:true,onUnsupported:key => warnings.push(key)});
    return {text,warnings};
  }},
];
function attempt(run,sample) {
  try {
    const {text,warnings} = run(sample);
    return {text,warnings};
  } catch (error) {
    return {text:'',warnings:[],error:error.message};
  }
}
function inspect({name,cases,run}) {
  const write = name.startsWith('latex/');
  const check = write ? checkOffice : checkLatex;
  const inputs = write ? [...cases,stacked,unknown] : cases;
  const rows = data.samples[name] = inputs.map(sample => {
    const observed = attempt(run,sample);
    let result = observed.error ? 'exception' : 'rejected';
    try {
      if (observed.text) result = check(sample,observed.text);
    } catch (error) {
      result = 'invalid';
      observed.error = error.message;
    }
    return {id:sample.id,result,...observed};
  });
  const positive = rows.slice(0,cases.length);
  const diagnostic = sample => {
    const row = rows.find(row => row.id === sample.id);
    if (row) return {result:row.result,warned:!!row.warnings.length};
  };
  data.summary[name] = {
    total:positive.length, preserved:positive.filter(r => r.result === 'preserved').length,
    warned:positive.filter(r => r.warnings.length).map(r => r.id),
    deviations:positive.filter(r => r.result !== 'preserved').map(r => [r.id,r.result]),
    negative:diagnostic(unknown),stacked:diagnostic(stacked),
  };
}

for (const method of methods) {
  inspect(method);
  data.batchMs[method.name] = [];
  data.summary[method.name].changedOutputs = 0;
}
for (let i=0; i<data.warmup + args.runs; i++) {
  for (const {name,cases,run} of rotate(methods,i)) {
    const batch = rotate(cases,i);
    const start = performance.now();
    const outputs = batch.map(sample => attempt(run,sample));
    const elapsed = performance.now() - start;
    if (i < data.warmup) continue;
    data.batchMs[name].push(elapsed);
    for (const [j,observed] of outputs.entries()) {
      const expected = data.samples[name][(i+j) % cases.length];
      if (observed.text !== expected.text || observed.error !== expected.error ||
          JSON.stringify(observed.warnings) !== JSON.stringify(expected.warnings)) {
        data.summary[name].changedOutputs++;
      }
    }
  }
}
for (const {name} of methods) data.summary[name].batchMs = stats(data.batchMs[name]);

if (args.pandoc) {
  inspect({name:'latex/Pandoc',cases:examples,run:s => asDocument(args.pandoc,s.latex)});
}
if (args.create) {
  const rows = data.samples['latex/FormulaWeave'].slice(0,examples.length);
  if (rows.some(row => !row.text)) throw Error('Cannot create a document with missing equations');
  const bytes = makeSeries(rows.map(row => row.text));
  data.summary.created = checkSeries(examples,documentXml(bytes));
  save(args.create,bytes);
}
if (args.series) {
  try {
    data.summary.series = checkSeries(examples,documentXml(readFileSync(args.series)));
  } catch (error) {
    data.summary.series = {error:error.code ?? error.message};
    process.exitCode = 1;
  }
}
report(data,args.out);
if (Object.values(data.summary).some(row => row.changedOutputs) ||
    Object.values(data.samples).flat().some(row => row.error)) process.exitCode = 1;
