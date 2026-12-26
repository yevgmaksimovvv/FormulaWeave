import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
export const MS = 'http://purl.oclc.org/ooxml/officeDocument/math';
const WS = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
const OPC = 'http://schemas.openxmlformats.org/package/2006/';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
export const main = 'word/document.xml';
export const types = '[Content_Types].xml';
export const links = 'word/_rels/document.xml.rels';
export const run = text => `<m:r><m:t>${text}</m:t></m:r>`;
export const fraction = (a, b) => `<m:f><m:num>${a}</m:num><m:den>${b}</m:den></m:f>`;
export const formula = content => `<m:oMath xmlns:m="${M}">${content}</m:oMath>`;
export const p = content => `<w:p>${content}</w:p>`;
export const basic = p(formula(fraction(run('x+1'), run('y'))));
export const names = `xmlns:w="${W}" xmlns:m="${M}"`;
export const xmlText = (bytes, name = main) => strFromU8(unzipSync(bytes)[name]);

export function modify(bytes, name, transform) {
  const parts = unzipSync(bytes);
  parts[name] = strToU8(transform(strFromU8(parts[name])));
  return zipSync(parts);
}

export function sample(body = basic, options = {}) {
  const { related = [], extra = {}, rels = '', strict = false } = options;
  const xml = text => strToU8(strict ? text.replaceAll(M, MS).replaceAll(W, WS)
    .replaceAll(REL, 'http://purl.oclc.org/ooxml/officeDocument/relationships/') : text);
  const parts = {
    [main]: xml(`<w:document ${names}><w:body>${body}</w:body></w:document>`),
    '_rels/.rels': xml(`<Relationships xmlns="${OPC}relationships">
      <Relationship Id="main" Type="${REL}officeDocument" Target="/${main}"/></Relationships>`),
    ...extra,
  };
  let declarations = '';
  let connections = '';
  for (const [i, [kind, root, content, name = kind + '.xml']] of related.entries()) {
    parts['word/' + name] = xml(`<w:${root} ${names}>${content}</w:${root}>`);
    declarations += `<Override PartName="/word/${name}" ContentType="${MIME}${kind}+xml"/>`;
    connections += `<Relationship Id="item${i}" Type="${REL}${kind}" Target="${name}"/>`;
  }
  parts[types] = xml(`<Types xmlns="${OPC}content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Default Extension="bin" ContentType="application/octet-stream"/>
    <Override PartName="/${main}" ContentType="${MIME}document.main+xml"/>${declarations}</Types>`);
  parts[links] = xml(`<Relationships xmlns="${OPC}relationships">${connections}${rels}</Relationships>`);
  return zipSync(parts);
}
