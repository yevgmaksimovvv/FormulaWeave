import {parseLatexSource} from '../core/source.js';
import {blank} from '../core/tree.js';

// Mask comments without moving any UTF-16 offsets. An escaped percent is literal.
const visible = text => text.replace(/\\.|%[^\r\n]*/gs, part => part[0] === '%' ? ' '.repeat(part.length) : part);
export const isEquation = text => /\\(?:begin|end)\s*\{\s*equation\b/.test(visible(text));

// One equation in ordinary text or an article. Keep document commands outside the math parser.
function locate(original) {
  const code = visible(original);
  const marks = [...code.matchAll(/\\(begin|end)\s*\{equation\}/g)];
  if (marks.length !== 2 || marks[0][1] !== 'begin' || marks[1][1] !== 'end' || original.includes('^^')) return;
  const [left,right] = marks;
  let start = left.index + left[0].length, end = right.index;
  let before = code.slice(0,left.index), after = code.slice(right.index + right[0].length);
  if (before.includes('\\begin{document}')) {
    if (!/\\end\{document\}\s*$/.test(after)) return;
    before = before.replace(/^\s*(?:\\documentclass\{article\}\s*)?(?:\\usepackage\{amsmath\}\s*)?\\begin\{document\}/, '');
    after = after.replace(/\\end\{document\}\s*$/, '');
  }
  const body = code.slice(start,end);
  const label = /\\label\s*\{([\p{L}\p{N}:._-]+)\}/u.exec(body);
  if (label) {
    if (!body.slice(0,label.index).trim()) start += label.index + label[0].length;
    else if (!body.slice(label.index + label[0].length).trim()) end = start + label.index;
    else return;
  }
  for (const prose of [before,after]) {
    const plain = prose.replace(/\\(?:eq)?ref\s*\{([\p{L}\p{N}:._-]+)\}/gu,
      (match,key) => key === label?.[1] ? '' : match);
    if (/[\\{}$#&^_]/.test(plain)) return;
  }
  // Reject other commands even inside arguments the parser may read as raw text.
  const expression = code.slice(start,end);
  if (/[\\$#&]/.test(expression.replace(/\\(?:(?:frac|sqrt|text)(?![a-zA-Z])|%)/g,''))) return;
  const snapshot = parseLatexSource(original.slice(start,end));
  if (!snapshot.tree || blank(snapshot.tree) || snapshot.warnings.some(w => !w.startsWith('Комментарии LaTeX'))) return;
  return {snapshot,start,end};
}

export function openEquation({extension,text,bytes}) {
  if (extension !== '.tex' || !isEquation(text)) return null;
  const original = bytes ? new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes) : text;
  const encoder = new TextEncoder();
  const input = bytes ?? encoder.encode(original);
  const fragment = locate(original);
  const ranges = new Map();
  function visit(node) {
    if (node.type === 'script' && node.position === 'side' && node.sup?.kind === 'number' && /^[0-9]$/.test(node.sup.value)) {
      const range = fragment.snapshot.exponentRangeOf(node.sup,'utf16');
      if (range) {
        const start = fragment.start + range.start, end = fragment.start + range.end;
        if (original.slice(start,end) === node.sup.value) ranges.set(Object.freeze({start,end,digit:node.sup.value}),range);
      }
    }
    for (const child of Object.values(node)) if (child && typeof child === 'object') visit(child);
  }
  if (fragment) visit(fragment.snapshot.tree);
  const targets = Object.freeze([...ranges.keys()].sort((a,b) => a.start-b.start));
  let current = original, revised;
  return Object.freeze({
    original, targets,
    get text() { return current; },
    get changed() { return current !== original; },
    get canRedo() { return !!revised && current === original; },
    change(target,digit) {
      const range = ranges.get(target);
      if (!range || current !== original || typeof digit !== 'string' || !/^[0-9]$/.test(digit) || digit === target.digit) return false;
      const edit = fragment.snapshot.replaceExponent(range,target.digit,digit);
      if (!edit.ok || !edit.snapshot.tree) return false;
      const next = original.slice(0,fragment.start) + edit.snapshot.source + original.slice(fragment.end);
      const output = encoder.encode(next);
      const offset = encoder.encode(original.slice(0,target.start)).length;
      if (input.length !== output.length || input[offset] !== target.digit.charCodeAt(0) ||
          !output.every((value,i) => value === (i === offset ? digit.charCodeAt(0) : input[i]))) return false;
      current = revised = next;
      return true;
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
