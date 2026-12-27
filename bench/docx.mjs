import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { checkSeries, word, xml } from './check.mjs';

export function documentXml(docx) {
  const part = 'word/document.xml';
  const files = unzipSync(docx,{filter:entry => entry.name === part && entry.originalSize <= 4_000_000});
  if (!files[part]) throw Error('Expected a small synthetic word/document.xml');
  const content = strFromU8(files[part]);
  const root = xml(content);
  if (root.localName !== 'document' || root.namespaceURI !== word) throw Error('Expected a WordprocessingML document');
  return content;
}

// A minimal document for a manual save/reopen experiment. One equation per
// paragraph, in corpus order. Nothing is opened or sent by the benchmark.
export function makeSeries(equations) {
  const parts = {};
  const add = (name,xml) => { parts[name] = strToU8(xml); };
  add('[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '</Types>');
  add('_rels/.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>');
  add('word/document.xml',
    '<w:document xmlns:w="' + word + '"><w:body>' +
    equations.map(eq => '<w:p>' + eq + '</w:p>').join('') + '<w:sectPr/></w:body></w:document>');
  return zipSync(parts,{mtime:new Date(2000,0,1)});
}

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// Keep file names, document content, parser diagnostics and free-form
// metadata out of the report. An unattributed document is still checkable.
function protocol(args) {
  const {app,version,imported,exported,edit = 'not-tested'} = args;
  if (!['not-tested','passed','failed'].includes(edit)) return null;
  if ([app,version,imported,exported].every(v => v === undefined)) {
    return {app:null,version:null,imported:null,exported:null,edit};
  }
  if (!args.source || !['word','google-docs','libreoffice'].includes(app) ||
      !['open-docx','upload-docx','convert-docx'].includes(imported) ||
      !['save-docx','download-docx'].includes(exported)) return null;
  if (!/^\d{1,5}(\.\d{1,5}){1,3}$/u.test(version) &&
      !(app === 'google-docs' && version === 'web-unversioned')) return null;
  return {app,version,imported,exported,edit};
}

function inspectFile(path,samples) {
  let hash = null;
  try {
    const bytes = readFileSync(path);
    hash = sha256(bytes);
    const rows = checkSeries(samples,documentXml(bytes));
    const status = rows.every(r => r.result === 'preserved') ? 'match' : 'mismatch';
    return {sha256:hash,status,count:rows.length,rows};
  } catch (error) {
    if (error.code === 'equation-count') return {sha256:hash,status:'mismatch',count:error.actual};
    return {sha256:hash,status:'error',reason:hash ? 'unreadable-document' : 'unreadable-file'};
  }
}

export function reviewSeries(args,samples) {
  const metadata = protocol(args);
  const input = args.source ? inspectFile(args.source,samples) : null;
  const {rows,...output} = inspectFile(args.series,samples);
  const states = [input?.status,output.status];
  const status = !metadata || states.includes('error') ? 'error'
    : states.includes('mismatch') ? 'mismatch' : 'match';
  return {
    transfer:{status,input,output,metadata,reason:metadata ? undefined : 'invalid-protocol'},
    series:rows ?? {error:output.reason ?? 'equation-count'},
  };
}

export function pandoc(executable,args,input) {
  const result = spawnSync(executable,args,{input,windowsHide:true,timeout:15000});
  if (result.error) throw Error('Pandoc: ' + result.error.code);
  const stderr = result.stderr.toString('utf8').trim();
  if (result.status !== 0) throw Error('Pandoc exit ' + result.status + ' ' + stderr);
  return {bytes:result.stdout,warnings:stderr ? [stderr] : []};
}

export function asDocument(executable,latex) {
  const {bytes,warnings} = pandoc(executable,[
    '--sandbox','--from=markdown+tex_math_dollars','--to=docx','--output=-',
  ],'$' + latex + '$');
  return {text:documentXml(bytes),warnings};
}
