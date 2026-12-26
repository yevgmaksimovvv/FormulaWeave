import { latexToOmml } from '@quirekit/math-omml';
import { ommlToLatex } from 'dwml-ts';
import { convertFormula } from '../src/core/index.js';
import { examples, implicit, stacked, unknown, variants } from './cases.mjs';
import { argumentShape, checkLatex, checkOffice, checkSeries } from './check.mjs';
import { environment, options, report, rotate, save, stats, version } from './common.mjs';
import { asDocument, documentXml, makeSeries, pandoc, reviewSeries, sha256 } from './docx.mjs';

const string = {type:'string'};
const args = options(500,{pandoc:string,series:string,create:string,source:string,
  app:string,version:string,imported:string,exported:string,edit:string,strict:{type:'boolean'}});
if (!args.series && ['source','app','version','imported','exported','edit','strict'].some(k => k in args)) {
  throw Error('A transfer protocol requires --series');
}
const data = {environment:environment(), summary:{}, warmup:60, samples:{}, batchMs:{}, sensitivity:{}};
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
  function evaluate(sample) {
    const observed = attempt(run,sample);
    let result = observed.error ? 'exception' : 'rejected';
    try {
      if (observed.text) {
        result = check(sample,observed.text);
        if (write && sample.id === 'function') observed.argument = argumentShape(observed.text);
      }
    } catch (error) {
      result = 'invalid';
      observed.error = error.message;
    }
    return {id:sample.id,result,...observed};
  }
  const rows = data.samples[name] = inputs.map(evaluate);
  const extra = write ? variants.latex : variants.omml;
  const sensitivity = data.sensitivity[name] = extra.map(({label,sample},i) => ({
    label,...(i ? evaluate(sample) : rows.find(row => row.id === sample.id)),
  }));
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
    sensitivity:sensitivity.map(({label,result,argument}) => ({label,result,argument})),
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
  data.summary.createdSha256 = sha256(bytes);
  data.summary.created = checkSeries(examples,documentXml(bytes));
  save(args.create,bytes);
}
if (args.series) {
  Object.assign(data.summary,reviewSeries(args,examples));
  const {status} = data.summary.transfer;
  if (status === 'error') process.exitCode = 1;
  if (status === 'mismatch' && args.strict) process.exitCode = 2;
}
report(data,args.out);
if (Object.values(data.summary).some(row => row.changedOutputs) ||
    [...Object.values(data.samples),...Object.values(data.sensitivity)].flat()
      .some(row => row.error || row.result === 'invalid')) process.exitCode = 1;
