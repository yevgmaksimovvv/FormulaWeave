import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, platform, release, cpus } from 'node:os';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';

export function stats(samples,{signed=false} = {}) {
  if (!samples.length) return {n:0,median:null,p95:null};
  const sorted = samples.slice().sort((a,b) => a-b);
  if (!sorted.every(x => Number.isFinite(x) && (signed || x >= 0))) throw Error('Invalid measurement');
  const n = sorted.length;
  return {n, median:(sorted[Math.floor((n-1)/2)] + sorted[Math.floor(n/2)]) / 2,
    p95:sorted[Math.ceil(n*0.95)-1]};
}

export function rotate(list,i) {
  const offset = i % list.length;
  return list.slice(offset).concat(list.slice(0,offset));
}

export function options(defaultRuns,extra = {}) {
  const {values} = parseArgs({options:{
    runs:{type:'string',default:String(defaultRuns)}, out:{type:'string'}, ...extra,
  }});
  const runs = Number(values.runs);
  if (!Number.isSafeInteger(runs) || runs < 1) throw Error('--runs must be a positive integer');
  return {...values,runs};
}

export function environment() {
  const git = (...args) => execFileSync('git',args,{
    cwd:new URL('../',import.meta.url),encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore'],
  }).trim();
  let commit = null, dirty = null;
  try {
    commit = git('rev-parse','HEAD');
    dirty = !!git('status','--porcelain');
  } catch { /* An archive might be built outside Git. */ }
  return {commit,dirty,utc:new Date().toISOString(),node:process.version,platform:platform(),
    release:release(),arch:arch(),cpu:cpus()[0]?.model.trim(),mathlive:version('../node_modules/mathlive')};
}

export function version(name) {
  return JSON.parse(readFileSync(new URL(name + '/package.json',import.meta.url),'utf8')).version;
}

export function report(data,path) {
  const json = JSON.stringify(data) + '\n';
  if (!path) return process.stdout.write(json);
  save(path,json);
  console.log(JSON.stringify(data.summary,null,2));
}

export function save(path,data) {
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,data,{flag:'wx'});
}
