import { DOMParser } from '@xmldom/xmldom';
import { convertLatexToMathMl, validateLatex } from 'mathlive/ssr';
import { office } from './cases.mjs';

const math = 'http://www.w3.org/1998/Math/MathML';
export const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const children = el => Array.from(el?.childNodes ?? []).filter(x => x.nodeType === 1);
const direct = (el,key,ns=office) => children(el).find(c => c.namespaceURI === ns && c.localName === key);
const clean = text => text.replace(/\s/gu,'').replaceAll('−','-');
const on = value => !['off','0','false'].includes(value);
const is = (el,ns,name) => el?.namespaceURI === ns && el.localName === name;
const hasText = el => Array.from(el.childNodes).some(c => [3,4].includes(c.nodeType) && c.data.trim());
export function xml(source) {
  return new DOMParser({ onError(level,message) { throw Error(message); } })
    .parseFromString(source, 'application/xml').documentElement;
}

// Check even the properties and runs omitted by the projection. Text may
// only occur in a leaf m:t directly below m:r in the measured vocabulary.
function invalidText(el) {
  if (is(el,office,'t')) return !is(el.parentNode,office,'r') || children(el).length !== 0;
  if (is(el,office,'r') && children(el).some(c =>
    !is(c,office,'t') && !is(c,office,'rPr') && !is(c,word,'rPr'))) return true;
  if (el.localName.endsWith('Pr') && clean(el.textContent)) return true;
  return hasText(el) || children(el).some(invalidText);
}

function paragraphSignals(item) {
  let paragraph = item.parentNode;
  while (paragraph && !is(paragraph,word,'p')) paragraph = paragraph.parentNode;
  if (!paragraph) return is(item.ownerDocument.documentElement,word,'document') ? ['missing-paragraph'] : [];
  const outside = el => !is(el,office,'oMath') && (Array.from(el.childNodes).some(c =>
    [3,4].includes(c.nodeType) && c.data.replace(/[\s\u200B\u2060]/gu,'')) || children(el).some(outside));
  const signals = [];
  if (outside(paragraph)) signals.push('adjacent-text');
  if (paragraph.getElementsByTagNameNS(office,'oMath').length !== 1) signals.push('shared-paragraph');
  return signals;
}

// No content is returned by this diagnostic, only the location of the
// function argument. A missing function and a split argument differ.
export function argumentShape(source) {
  const root = xml(source);
  const fn = root.getElementsByTagNameNS(office,'func')[0];
  if (!fn) return 'no-function';
  const arg = direct(fn,'e');
  if (!arg) return 'no-argument';
  if (direct(arg,'d')) return 'delimiter';
  const text = clean(arg.textContent);
  if (text === '(') return 'opening-only';
  if (text === '(θ)') return 'text-parentheses';
  return 'other';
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
  if (invalidText(actual)) return 'invalid';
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
  if (equations.length !== samples.length) throw Object.assign(
    Error('Expected ' + samples.length + ' equations in order, got ' + equations.length),
    {code:'equation-count',actual:equations.length});
  return samples.map((sample,i) => {
    const item = equations[i];
    const equationResult = checkOffice(sample,item.toString());
    const signals = paragraphSignals(item);
    const result = equationResult === 'preserved' && signals.length ? 'outside-equation' : equationResult;
    return {id:sample.id,result,equationResult,signals};
  });
}

// A common third parser for both LaTeX writers. Only the property checks
// below are claimed; this does not establish general TeX equivalence.
function mathTree(el) {
  if (el.namespaceURI !== math) throw Error('Unexpected MathML namespace');
  const name = el.localName;
  if (name === 'merror') throw Error('MathML conversion failed');
  const elements = children(el);
  if (['mi','mn','mo','mtext'].includes(name)) {
    if (elements.length) throw Error('Expected MathML token');
    if (name === 'mo' && el.textContent === '\u2062') return null;
    const text = clean(el.textContent);
    return text ? [name,el.getAttribute('mathvariant'),text] : null;
  }
  if (hasText(el)) throw Error('Unexpected text outside MathML token');
  if (name === 'mspace') {
    if (elements.length) throw Error('Expected empty mspace');
    return null;
  }
  // Count original operands before normalising spacing or invisible operators.
  const arity = {mfrac:2,mroot:2,msub:2,msup:2,munder:2,mover:2,msubsup:3,munderover:3}[name];
  const parts = elements.map(mathTree).filter(Boolean);
  if (arity && (elements.length !== arity || parts.length !== arity)) return ['wrong-arity'];
  if (name === 'mfrac' && el.hasAttribute('linethickness')) {
    const width = el.getAttribute('linethickness').trim();
    if (!/^(thin|medium|thick)$/u.test(width) && !(/^(?:\d+(?:\.\d*)?|\.\d+)(?:em|ex|px|pt|%)?$/u.test(width)
        && parseFloat(width) > 0)) return ['invalid-bar'];
  }
  if (['mrow','math'].includes(name) && parts.length === 1) return parts[0];
  return [name === 'munderover' ? 'msubsup' : name,...parts];
}

// An escaped percent is a token. A bare percent starts a comment, which
// could hide part of a candidate from the renderer in this limited corpus.
function validSyntax(text) {
  const stack = [];
  for (const [token,command,env] of text.matchAll(/\\(begin|end)\s*\{([a-zA-Z*]+)\}|\\(?:[a-zA-Z]+|.)|[{}%]/gu)) {
    if (token === '%') return false;
    if (command === 'begin') stack.push(env);
    else if (command === 'end') {
      if (stack.pop() !== env) return false;
    } else if (token === '{') stack.push('{');
    else if (token === '}' && stack.pop() !== '{') return false;
    else if (token === '\\begin' || token === '\\end') return false;
  }
  return !stack.length;
}

function parseMathML(text) {
  const root = xml(text);
  const standalone = root.localName === 'math' && root.namespaceURI === math;
  const doc = standalone ? root : xml('<math xmlns="' + math + '">' + text + '</math>');
  return {standalone, shape:JSON.stringify(mathTree(doc))};
}

export function checkLatex(sample,text) {
  if (!validSyntax(text) || validateLatex(text).length) return 'invalid';
  const shape = tex => parseMathML(convertLatexToMathMl(tex)).shape;
  const actual = shape(text);
  if (actual === shape(sample.latex)) return 'preserved';
  if (sample.id === 'implicit' && actual === shape('\\int_0^1 f(t)')) return 'preserved';
  return 'different';
}

export function checkCopy(text, digit = '3') {
  if (digit !== '3' && digit !== '4') throw Error('Unexpected reference digit');
  const {standalone,shape} = parseMathML(text);
  const reference = parseMathML(
    '<mfrac><msqrt><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow></msqrt>' +
    '<mrow><mi>y</mi><mo>-</mo><mn>' + digit + '</mn></mrow></mfrac>');
  return {standalone,correct:shape === reference.shape};
}
