import { readFileSync, readdirSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { join } from 'node:path';
// Read name ID 13 from bundled WOFF2 fonts. Input is restricted to fixed build dependencies.
function license(file) {
  const b=readFileSync(file);
  if(b.toString('ascii',0,4)!=='wOF2') throw Error('Expected WOFF2');
  let p=48,offset=0,names;
  function integer() {
    let n=0,v;
    do {v=b[p++];n=n*128+(v&127)} while(v&128);
    return n;
  }
  for(let i=0;i<b.readUInt16BE(12);i++) {
    const flags=b[p++],index=flags&63,fmt=flags>>6;
    if(index===63)p+=4;
    if(index===5)names=offset;
    const length=integer();
    const transformed=(index===10||index===11)?fmt===0:fmt!==0;
    offset+=transformed?integer():length;
  }
  if(names===undefined)throw Error('No name table');
  const t=brotliDecompressSync(b.subarray(p,p+b.readUInt32BE(20))).subarray(names);
  for(let i=0;i<t.readUInt16BE(2);i++) {
    const entry=6+12*i,platform=t.readUInt16BE(entry),id=t.readUInt16BE(entry+6);
    if(id!==13||![0,3].includes(platform))continue;
    const length=t.readUInt16BE(entry+8),start=t.readUInt16BE(4)+t.readUInt16BE(entry+10);
    return Buffer.from(t.subarray(start,start+length)).swap16().toString('utf16le');
  }
  throw Error('No license in '+file);
}
export function fontCredits(dir) {
  const groups = new Map();
  for (const name of readdirSync(dir).filter(x => x.endsWith('.woff2')).sort()) {
    const content = license(join(dir, name));
    const names = groups.get(content) || [];
    names.push(name);
    groups.set(content, names);
  }
  return [...groups].map(([content, names]) => names.join(', ') + '\n\n' + content).join('\n\n');
}
