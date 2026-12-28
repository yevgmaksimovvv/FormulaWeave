import { parseFormula, serializeFormula } from '../core/index.js';
import { row, script, text } from '../core/tree.js';
import { unique } from '../core/model.js';
import { makeDraft } from './draft.js';
import { project } from './projection.js';

// Only the explicit command calls this reader. Keep runs verbatim, splitting
// just the last factor before a power so the exponent has the right base.
export function unitTree(value) {
  if(typeof value!=='string' || value.length>128) throw Error('Введите до 128 знаков единицы.');
  const factor=/([\p{L}°%‰℃℉]+)([⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+|\^(?:[+−-]?\d+|\{[+−-]?\d+\}|\([+−-]?\d+\)))?/gu;
  const spaces=/^\p{Zs}*$/u, separator=/^(?:\p{Zs}+|\p{Zs}*[·⋅×*/]\p{Zs}*)$/u;
  const invalid='Введите единицу с пробелами, точкой, косой чертой или целой степенью, например м/с².';
  let end=0, from=0;
  const parts=[];
  for(const match of value.matchAll(factor)) {
    const [whole,name,power]=match;
    if(!(end ? separator : spaces).test(value.slice(end,match.index))) throw Error(invalid);
    end=match.index+whole.length;
    if(!power) continue;
    if(from<match.index) parts.push(text(value.slice(from,match.index)));
    const suffix=power.startsWith('^') ? '^('+power.slice(1).replace(/[{}()]/g,'')+')' : power;
    const {sup}=parseFormula('x'+suffix,'unicodemath').tree;
    parts.push(script(text(name),null,sup));
    from=end;
  }
  if(!end || !spaces.test(value.slice(end))) throw Error(invalid);
  if(from<value.length) parts.push(text(value.slice(from)));
  return row(parts);
}

const boundary='Выделите единицу целиком в быстром вводе. Проверьте границы команд и оформление соседних знаков.';
const marker='\uE000';

// A probe must produce exactly one independent atom, never part of a
// comment, text run, command name or colour. Compare with the real reparse.
function substitute(tree,unit) {
  let found=false;
  function visit(node) {
    if(!node || typeof node!=='object') return node;
    if(Array.isArray(node)) return node.map(visit);
    if(node.type==='symbol' && node.value===marker) {
      if(found) throw Error(boundary);
      found=true;
      return unit;
    }
    const before=found;
    for(const key of Object.keys(node)) node[key]=visit(node[key]);
    if(node.type==='row' && unit.type==='row') node.children=node.children.flatMap(n=>n===unit ? n.children : [n]);
    if(found!==before && node.type==='style' && node.variant?.includes('italic')) {
      throw Error('Единица попала в курсив. Вынесите её за границу команды начертания.');
    }
    return node;
  }
  const result=visit(tree);
  if(!found) throw Error(boundary);
  return result;
}

export function unitEdit({draft,view,losses},source,start,end,value) {
  const format=view!=='auto' ? view : draft.format==='auto' ? 'latex' : draft.format;
  if(!['latex','ascii','unicodemath'].includes(format)) throw Error('Перейдите в LaTeX и выделите единицу в строке ввода.');
  const shown=project(draft,view);
  if(source!==shown.text || source.includes(marker) || !Number.isInteger(start) || !Number.isInteger(end) ||
      start<0 || start>end || end>source.length || draft.source.trim() && !draft.ready) throw Error(boundary);
  if(draft.tree && JSON.stringify(parseFormula(source,format).tree)!==JSON.stringify(draft.tree)) {
    throw Error('В текущем виде отличается структура или оформление. Вернитесь к исходнику.');
  }
  for(const token of source.matchAll(/\\[a-zA-Z]+|[a-zA-Z]+/g)) {
    if(!token[0].startsWith('\\') && format==='latex') continue;
    if([start,end].some(i=>i>token.index && i<token.index+token[0].length)) throw Error(boundary);
  }
  const unit=unitTree(value);
  // Preserve structural whitespace outside quoted unit text. In a keyboard
  // expression the gap in 1/2 m ends the denominator before the unit.
  const selected=source.slice(start,end);
  const gap = format!=='latex' && /^[ \t\r\n]/.test(selected || value) ? ' ' : '';
  const tail = format!=='latex' && /[ \t\r\n]$/.test(selected) ? ' ' : '';
  const insert=piece=>source.slice(0,start)+gap+piece+tail+source.slice(end);
  const probe=parseFormula(insert(marker),format).tree;
  if (draft.tree) {
    // When the marker takes the place of an existing command argument,
    // removal or substitution must reconstruct the original tree exactly.
    let restored;
    if (selected.trim()) {
      // Keep boundary thin spaces inside the fragment while parsing LaTeX.
      const fragment=format==='latex' ? '{'+selected+'}' : selected;
      restored=substitute(structuredClone(probe),parseFormula(fragment,format).tree);
    } else {
      function withoutMarker(node) {
        if (!node || typeof node!=='object') return node;
        if (Array.isArray(node)) return node.map(withoutMarker);
        if (node.type==='row') {
          return row(node.children.filter(child=>child.type!=='symbol' || child.value!==marker).map(withoutMarker));
        }
        for(const key of Object.keys(node)) node[key]=withoutMarker(node[key]);
        return node;
      }
      restored=withoutMarker(structuredClone(probe));
    }
    if (JSON.stringify(restored)!==JSON.stringify(draft.tree)) throw Error(boundary);
  }
  const expected=substitute(probe,unit);
  const piece=serializeFormula(unit,format);
  const next=makeDraft(insert(piece.text),format,{context:draft.context,
    warnings:unique(losses,draft.warnings,shown.warnings,piece.warnings)});
  if(!next.ready || JSON.stringify(expected)!==JSON.stringify(next.tree)) throw Error(boundary);
  return {draft:next,caret:start+gap.length+piece.text.length+tail.length,
    losses:unique(losses,draft.provenance,shown.warnings,piece.warnings)};
}
