import { spawnSync } from 'node:child_process';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

export function documentXml(docx) {
  const part = 'word/document.xml';
  const files = unzipSync(docx,{filter:entry => entry.name === part && entry.originalSize <= 4_000_000});
  if (!files[part]) throw Error('Expected a small synthetic word/document.xml');
  return strFromU8(files[part]);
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
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    equations.map(eq => '<w:p>' + eq + '</w:p>').join('') + '<w:sectPr/></w:body></w:document>');
  return zipSync(parts);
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
