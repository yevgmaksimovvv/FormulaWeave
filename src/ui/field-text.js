import { convertLatexToMathMl } from 'mathlive';
import { parseFormula, serializeFormula } from '../core/index.js';
import { fromField, toField } from './appearance.js';
import { makeDraft } from './model.js';
import { readXML } from '../core/xml.js';
import { checkString, limits } from '../core/tree.js';

const uncertain = 'Некоторые знаки, пробелы или оформление текста могли измениться. Сверьте запись с исходником.';

// Locate complete text groups, never arbitrary command arguments. Escaped
// braces and matrix separators must not affect the nesting depth.
function groups(latex) {
  const result=[];
  let start=0, depth=0;
  for(const token of latex.matchAll(/\\text\{|\\(?:[a-zA-Z]+|.)|[{}]/gsu)) {
    if(token[0]==='\\text{') {
      if(depth) throw Error();
      start=token.index;
      depth=1;
    } else if(depth && token[0]==='{') depth++;
    else if(depth && token[0]==='}' && --depth===0) {
      const end=token.index+1;
      const style=latex.slice(Math.max(start-48,0),start).match(
        /\\(?:mathtt|mathsf|mathit|mathrm|mathbf|mathbfit|boldsymbol|textcolor\{#[\da-fA-F]{6}\})\{$/);
      result.push({start,end,source:latex.slice(start,end),style:style?.[0]});
    }
  }
  if(depth) throw Error();
  return result;
}

// MathLive writes both A€B and A€ B as A\euro B. Only its text nodes
// distinguish these. Never reconstruct any mathematical node from MathML.
function readLayout(fragment) {
  checkString(fragment);
  const xml=fragment.replaceAll('&nbsp;','&#160;').replaceAll('&ne;','&#8800;');
  const root=readXML('<math>'+xml+'</math>');
  const values=[], shape=[];
  function visit(node) {
    shape.push(node.localName,'(');
    if(node.localName==='mtext') {
      if(node.firstChild && (node.firstChild!==node.lastChild || node.firstChild.nodeType!==3)) throw Error();
      values.push(node.textContent);
    } else {
      for(const child of Array.from(node.childNodes)) if(child.nodeType===1) visit(child);
    }
    shape.push(')');
  }
  visit(root);
  return {values,shape:shape.join('')};
}

// Both nesting orders of overset/underset can become a single munderover.
// The same XML element can also represent an operator with limits. Recover
// the permutation by placing unique labels on the *checked* formula, not by
// guessing from the element name or matching possibly identical strings.
function slotOrder(latex, slots, actual, cached, maxMatrixCols) {
  if(actual.values.length!==slots.length) throw Error();
  if(slots.length<2) return null;
  let marked='',offset=0;
  const labels=new Map();
  for(const [index,slot] of slots.entries()) {
    const label='FWslot'+index;
    labels.set(label,index);
    marked+=latex.slice(offset,slot.start)+'\\text{'+label+'}';
    offset=slot.end;
  }
  marked+=latex.slice(offset);
  if(cached?.marked===marked && cached.shape===actual.shape && cached.maxMatrixCols===maxMatrixCols) return cached;
  const draft=makeDraft(fromField(marked),'mathlive');
  if(!draft.preview) throw Error();
  let probeLatex=toField(draft.preview);
  // MathLive 0.111.4's static converter ignores maxMatrixCols in options.
  // Specify the active field's columns on each probe matrix explicitly.
  if(maxMatrixCols!==undefined && draft.kinds.has('matrix')) {
    if(!Number.isSafeInteger(maxMatrixCols) || maxMatrixCols<1 || maxMatrixCols>limits.cells) throw Error();
    const columns='['+'c'.repeat(maxMatrixCols)+']';
    probeLatex=probeLatex.replace(/\\begin\{(?:[pbBvV]?matrix|smallmatrix)\}/g,open=>open+columns);
    checkString(probeLatex);
  }
  const probe=readLayout(convertLatexToMathMl(probeLatex));
  if(probe.shape!==actual.shape) throw Error();
  const order=probe.values.map(label=>{
    const index=labels.get(label);
    if(!labels.delete(label)) throw Error();
    return index;
  });
  if(labels.size) throw Error();
  return {marked,shape:actual.shape,order,maxMatrixCols};
}

// A partial range may export text as a list of mi elements. Determine which
// characters really belong to \text from their individual LaTeX atoms. Do
// not treat mathematical identifiers as text even if they look identical.
function selectedRuns(field, selection) {
  const values=[];
  if(selection.ranges.length!==1) throw Error();
  const [start,end]=selection.ranges[0];
  let inText=false;
  for(let i=start; i<end; i++) {
    const atom=field.getValue(i,i+1,'latex');
    if(!atom.startsWith('\\text{') || !atom.endsWith('}')) {
      inText=!!(inText && !atom && field.getValue(i+1,i+2,'latex')==='\\text{{}}');
      continue;
    }
    const fragment=atom==='\\text{{}}' ? '<mi> </mi>' : field.getValue(i,i+1,'math-ml');
    checkString(fragment);
    const part=readXML(fragment);
    if(!['mi','mtext'].includes(part.localName) || part.firstChild?.nodeType!==3 || part.firstChild!==part.lastChild) throw Error();
    if(inText) values[values.length-1]+=part.textContent;
    else values.push(part.textContent);
    inText=true;
  }
  return values;
}

function visibleText(value, latex) {
  // Empty terminator groups in \textbackslash{} and similar commands appear
  // as an extra blank in MathLive's mtext. Keep any real following space.
  const terminators=latex.match(/\\text(?:backslash|asciitilde|asciicircum)\{\}/g)??[];
  if(!terminators.length) return value;
  let count=0;
  const text=value.replace(/([\\^~]) /g,(_,symbol)=>{count++;return symbol;});
  if(count!==terminators.length) throw Error();
  return text;
}

// The original spelling matters when the renderer itself normalizes a
// straight quote, nonbreaking space or repeated spaces. Carry the original
// characters through an edit to another part of that same text run.
function spelling(run) {
  const literal=parseFormula(run.source,'latex').tree;
  if(literal.type!=='text') throw Error();
  if(literal.value===run.value) return null;
  const actual=Array.from(run.value);
  const chars=literal.value.match(/\s+|\S/gu)??[];
  const glyphs={'"':'”',"'":'’','`':'‘'};
  if(chars.length!==actual.length || chars.some((ch,i)=>
    ch!==actual[i] && (glyphs[ch]??(ch.trim()?'':' '))!==actual[i])) throw Error();
  return chars;
}

function retainSpelling(run, value, selection) {
  const chars=spelling(run);
  if(!chars) return value;
  const old=Array.from(run.value), next=Array.from(value);
  if(selection) {
    const start=run.value.indexOf(value);
    if(start<0 || start!==run.value.lastIndexOf(value)) throw Error();
    const offset=Array.from(run.value.slice(0,start)).length;
    return chars.slice(offset,offset+next.length).join('');
  }
  let front=0, back=0;
  const bound=Math.min(old.length,next.length);
  while(front<bound && old[front]===next[front]) front++;
  while(back<bound-front && old.at(-1-back)===next.at(-1-back)) back++;
  return chars.slice(0,front).join('')+next.slice(front,next.length-back).join('')+
    chars.slice(chars.length-back).join('');
}

function encode(value) {
  const output=serializeFormula({type:'text',value},'mathlive');
  if(output.warnings.length) throw Error();
  return output.text;
}

// The preview is generated from the authoritative tree. Read its exact
// spelling once. Later replacements affect only the contents of text groups.
export function readFieldText(field, previous=null, selection=null, preview=null) {
  const latex=selection ? field.getValue(selection,'latex') : field.value;
  return readRuns(field,previous,selection,preview,latex);
}

// A cached field value can conceal wrapped rows. Check the actual expanded
// layout while retaining only spellings verified against live mtext values.
export function readExpandedFieldText(field,preview,current) {
  const latex=field.getValue('latex-expanded');
  if(current.warning) return null;
  if(!current.runs.length) return latex;
  const expanded=latex===current.latex ? current : readRuns(field,current,null,preview,latex);
  if(expanded.warning || expanded.runs.length!==current.runs.length) return null;
  try {
    for(const run of expanded.runs) spelling(run);
    return expanded.source;
  } catch {
    return null;
  }
}

function readRuns(field,previous,selection,preview,latex) {
  if(!latex.includes('\\text{')) return {latex,source:latex,signature:'',runs:[]};
  try {
    const slots=groups(latex);
    const original=preview===null ? null : groups(preview);
    if(original && original.length!==slots.length) throw Error();
    const actual=selection && slots.length===1 ? {values:selectedRuns(field,selection)}
      : readLayout(selection ? field.getValue(selection,'math-ml') : field.getValue('math-ml'));
    const layout=slotOrder(latex,slots,actual,previous?.layout,field.maxMatrixCols);
    const visible=[],priorSlots=[];
    const priorOrder=preview!==null && preview!==latex
      ? slotOrder(preview,original,actual,layout,field.maxMatrixCols)?.order
      : previous?.layout?.shape===layout?.shape ? previous?.layout?.order : null;
    actual.values.forEach((value,i)=>{
      const index=layout?.order[i]??i;
      visible[index]=value;
      priorSlots[index]=priorOrder?.[i]??index;
    });
    let source='',offset=0,warning=previous?.warning;
    if(previous && previous.runs.length!==slots.length && previous.runs.some(spelling)) warning=uncertain;
    const runs=slots.map((slot,i)=>{
      const value=visibleText(visible[i],slot.source);
      const prior=previous?.runs.length===slots.length ? previous.runs[priorSlots[i]] : null;
      const verified=original?.[priorSlots[i]];
      let body=verified?.source;
      if(!body) {
        try {
          if(prior?.style && !slot.style) warning=uncertain;
          body=prior?.value===value ? prior.source :
            encode(prior?retainSpelling(prior,value,selection):value);
        } catch {
          body=encode(value);
          warning=uncertain;
        }
      }
      source+=latex.slice(offset,slot.start)+body;
      offset=slot.end;
      return {value,source:body,style:verified?.style??slot.style};
    });
    source+=latex.slice(offset);
    return {latex,source,runs,signature:JSON.stringify(visible),layout,warning};
  } catch {
    // Mismatched boundaries are not evidence that an inferred conversion
    // is safe. Keep the prior draft recoverable and require confirmation.
    return {latex,source:latex,signature:null,runs:[],warning:uncertain};
  }
}
