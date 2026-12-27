import {parseLatexSource} from '../core/source.js';
import {blank, limits} from '../core/tree.js';
import {isEquation, scan} from './environments.js';
export {isEquation};

// Explicit arguments only, never a command suffix or text inside a label.
const call = /((?<![a-zA-Z\\])(?:[a-zA-Z]|\\(?:sin|cos|tan|cot|ln|log|exp|sqrt))\s*(?:\\left\s*)?([({])\s*)([a-zA-Z0-9]+(?:[+-][a-zA-Z0-9]+)*)\s*(?:\\right\s*)?([)}])/g;
const argument = /^[a-zA-Z0-9]+(?:[+-][a-zA-Z0-9]+)*$/;

function locate(original) {
  const {environments,body,issue,missing} = scan(original);
  if (issue) return {issue,missing,environments,targets:[]};
  const ranges = new Map();
  for (const env of environments) for (const [index,row] of env.rows.entries()) {
    const {start,end} = row;
    const context = {environment:env.name + (env.starred ? '*' : ''), row:index+1};
    const expression = env.content ? env.content.slice(start-env.start,end-env.start) : body.slice(start,end);
    const snapshot = parseLatexSource(expression);
    if (!snapshot.tree || blank(snapshot.tree) || snapshot.warnings.length || ranges.size > limits.cells) {
      return {issue:{start,end,message:'Не удалось проверить строку формулы.'},environments,targets:[]};
    }
    function visit(node) {
      if (node.type === 'script' && node.position === 'side' && node.sup?.kind === 'number' && /^[0-9]$/.test(node.sup.value)) {
        const range = snapshot.exponentRangeOf(node.sup,'utf16');
        if (range) {
          const left = start + range.start, right = start + range.end, digit = node.sup.value;
          if (original.slice(left,right) === digit) ranges.set(Object.freeze({...context,kind:'exponent',start:left,end:right,digit,value:digit}),{snapshot,range});
        }
      }
      for (const child of Object.values(node)) if (child && typeof child === 'object') visit(child);
    }
    visit(snapshot.tree);
    // An unbraced numerator can itself look like an operator in front
    // of a function call. The token after it belongs to the denominator.
    const denominators = new Set();
    for (const part of expression.matchAll(/\\frac(?![A-Za-z])\s*(?:[^\s{}\\]|\\[a-zA-Z]+|\\.)\s*/gu)) {
      denominators.add(part.index + part[0].length);
    }
    for (const m of expression.matchAll(call)) {
      if (denominators.has(m.index)) continue;
      const pos = start+m.index, left = pos+m[1].length, value = m[3];
      // A single letter before a brace can be the ungrouped numerator
      // of \frac f{x}. Only commands take a braced function argument.
      if (m[2] === '{' && m[0][0] !== '\\') continue;
      let prior = m.index-1;
      while (prior >= 0 && /\s/u.test(expression[prior])) prior--;
      if (prior >= 0 && !/[({=<>+,;:*/|\-]/.test(expression[prior])) continue;
      if ((m[2] === '(') !== (m[4] === ')') || original.slice(pos,pos+m[0].length) !== m[0]) continue;
      ranges.set(Object.freeze({...context,kind:'argument',value,start:left,end:left+value.length}),{});
    }
    if (ranges.size > limits.cells) return {issue:{start,end,message:'Слишком много мест правки.'},environments,targets:[]};
  }
  return {environments,ranges,targets:[...ranges.keys()].sort((a,b) => a.start-b.start)};
}

export function openEquation({extension,text,bytes}) {
  if (extension !== '.tex' || !isEquation(text)) return null;
  const original = bytes ? new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes) : text;
  const encoder = new TextEncoder();
  const input = bytes ? new Uint8Array(bytes) : encoder.encode(original);
  const {targets,environments,issue,missing,ranges} = locate(original);
  let current = original, revised;
  function commit(start,end,value) {
    const next = original.slice(0,start) + value + original.slice(end);
    if (next.length > limits.source + Number(next.startsWith('\uFEFF'))) return false;
    const before = encoder.encode(original.slice(0,start)).length;
    const after = before + encoder.encode(original.slice(start,end)).length;
    const insert = encoder.encode(value);
    const output = encoder.encode(next);
    const delta = insert.length - (after-before);
    if (input.length+delta !== output.length || !output.every((byte,i) =>
      byte === (i < before ? input[i] : i < before+insert.length ? insert[i-before] : input[i-delta]))) return false;
    if (locate(next).issue) return false;
    current = revised = next;
    return true;
  }
  return Object.freeze({
    original, targets:Object.freeze(targets), environments, issue:issue && Object.freeze(issue), missing,
    get text() { return current; },
    get changed() { return current !== original; },
    get canRedo() { return !!revised && current === original; },
    repair(text) {
      if (!missing || text !== missing || current !== original) return false;
      const start = issue.start;
      if (commit(start,start,text)) return true;
      // A trailing comment can absorb the closer. Retry on a fresh line.
      return start === original.length && commit(start,start,(original.match(/\r\n|[\r\n]/)?.[0] ?? '\n')+text);
    },
    change(target,value) {
      const edit = ranges?.get(target);
      if (!edit || current !== original || typeof value !== 'string' || value === target.value) return false;
      if (target.kind === 'argument') {
        if (value.length > 64 || !argument.test(value)) return false;
      } else if (!/^[0-9]$/.test(value) || !edit.snapshot.replaceExponent(edit.range,target.digit,value).ok) return false;
      return commit(target.start,target.end,value);
    },
    undo() {
      if (current === original) return false;
      current = original;
      return true;
    },
    redo() {
      if (!revised || current !== original) return false;
      current = revised;
      return true;
    },
  });
}
