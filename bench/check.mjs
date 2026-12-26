import { DOMParser } from '@xmldom/xmldom';
import { convertLatexToMathMl } from 'mathlive/ssr';
import { office } from './cases.mjs';

const math = 'http://www.w3.org/1998/Math/MathML';
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const children = el => Array.from(el?.childNodes ?? []).filter(x => x.nodeType === 1);
const direct = (el,key,ns=office) => children(el).find(c => c.namespaceURI === ns && c.localName === key);
const clean = text => text.replace(/\s/gu,'').replaceAll('−','-');
const on = value => !['off','0','false'].includes(value);
function xml(source) {
  return new DOMParser({ onError(level,message) { throw Error(message); } })
    .parseFromString(source, 'application/xml').documentElement;
}

// Compare the editable arguments, including position and multiplicity. Runs
// can be split by different writers. Extra properties like font are ignored.
function project(el,mode) {
  if (el.namespaceURI !== office) throw Error('Unexpected XML namespace');
  const name = el.localName;
  const props = direct(el,name + 'Pr');
  function prop(key,fallback) {
    const node = direct(props,key);
    return node ? node.getAttributeNS(office,'val') ?? '' : fallback;
  }
  if (name === 'r') {
    const bold = direct(direct(el,'rPr',word),'b',word);
    const styled = ['b','bi'].includes(prop('sty')) || (bold && on(bold.getAttributeNS(word,'val')));
    const text = children(el).filter(c => c.namespaceURI === office && c.localName === 't')
      .map(c => clean(c.textContent)).join('');
    return Array.from(text, ch => {
      const boldV = ch === '𝐯' || ch === '𝒗';
      const base = boldV ? 'v' : ch;
      return (styled || boldV) && mode !== 'plain' ? ['bold',base] : base;
    });
  }
  const body = children(el).filter(c => c !== props).flatMap(c => project(c,mode));
  if (mode === 'ungroup' && ['func','fName','box','e'].includes(name)) return body;
  let options = [];
  if (name === 'd') {
    options = [prop('begChr','('),prop('endChr',')')];
    if (mode === 'ungroup') return [options[0],...body,options[1]];
  }
  if (name === 'f') options = [prop('type','bar')];
  if (name === 'rad') {
    options = [on(prop('degHide','0'))];
    if (options[0] && body[0]?.[0] === 'deg' && !body[0][2].length) body.shift();
  }
  if (name === 'nary') {
    options = [prop('chr','∫'),on(prop('subHide','0')),on(prop('supHide','0'))];
    if (mode === 'ungroup') return [[name,options,...body.slice(0,2)],...body.slice(2)];
  }
  return [[name, options, body]];
}

export function checkOffice(sample,source) {
  const root = xml(source);
  const items = root.namespaceURI === office && root.localName === 'oMath'
    ? [root] : root.getElementsByTagNameNS(office,'oMath');
  if (!items.length) return 'no-object';
  if (items.length !== 1) return 'multiple-objects';
  const actual = items[0];
  if (sample.id === 'unknown') return actual.textContent.includes('notacommand') ? 'literal' : 'different';
  if (sample.id === 'stacked' && actual.textContent.includes('\\substack')) return 'literal';
  const reference = xml(sample.omml);
  const same = (mode,expected = reference) => JSON.stringify(project(actual,mode)) === JSON.stringify(project(expected,mode));
  if (same('full') || (sample.alternate && same('full',xml(sample.alternate)))) return 'preserved';
  if (sample.id === 'styled' && same('plain')) return 'style';
  if (['matrix','padded'].includes(sample.id) && !actual.getElementsByTagNameNS(office,'m').length) {
    return 'no-grid';
  }
  if (['function','log'].includes(sample.id) && same('ungroup')) return 'grouping';
  if (['sum','integral'].includes(sample.id)) {
    const nary = direct(actual,'nary');
    if (nary && !clean(direct(nary,'e')?.textContent ?? '') && same('ungroup')) return 'outside';
  }
  return 'different';
}

export function checkSeries(samples,documentXml) {
  const equations = Array.from(xml(documentXml).getElementsByTagNameNS(office,'oMath'));
  if (equations.length !== samples.length) {
    throw Error('Expected ' + samples.length + ' equations in order, got ' + equations.length);
  }
  return samples.map((sample,i) => ({id:sample.id, result:checkOffice(sample,equations[i].toString())}));
}

// A common third parser for both LaTeX writers. Only the property checks
// below are claimed; this does not establish general TeX equivalence.
function mathTree(el) {
  if (el.namespaceURI !== math) throw Error('Unexpected MathML namespace');
  const name = el.localName;
  if (name === 'merror') throw Error('MathML conversion failed');
  if (name === 'mspace' || (name === 'mo' && el.textContent === '\u2062')) return null;
  if (['mi','mn','mo','mtext'].includes(name)) {
    if (children(el).length) throw Error('Expected MathML token');
    const text = clean(el.textContent);
    return text ? [name,el.getAttribute('mathvariant'),text] : null;
  }
  if (Array.from(el.childNodes).some(c => c.nodeType === 3 && c.data.trim())) {
    throw Error('Unexpected text outside MathML token');
  }
  const parts = children(el).map(mathTree).filter(Boolean);
  if (name === 'mfrac' && parts.length !== 2) throw Error('Expected numerator and denominator');
  if (['mrow','math'].includes(name) && parts.length === 1) return parts[0];
  return [name === 'munderover' ? 'msubsup' : name,...parts];
}

function parseMathML(text) {
  const root = xml(text);
  const standalone = root.localName === 'math' && root.namespaceURI === math;
  const doc = standalone ? root : xml('<math xmlns="' + math + '">' + text + '</math>');
  return {standalone, shape:JSON.stringify(mathTree(doc))};
}

export function checkLatex(sample,text) {
  const shape = tex => parseMathML(convertLatexToMathMl(tex)).shape;
  const actual = shape(text);
  if (actual === shape(sample.latex)) return 'preserved';
  if (sample.id === 'implicit' && actual === shape('\\int_0^1 f(t)')) return 'preserved';
  return 'different';
}

export function checkCopy(text) {
  const {standalone,shape} = parseMathML(text);
  const reference = parseMathML(
    '<mfrac><msqrt><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow></msqrt>' +
    '<mrow><mi>y</mi><mo>-</mo><mn>3</mn></mrow></mfrac>');
  return {standalone,correct:shape === reference.shape};
}
