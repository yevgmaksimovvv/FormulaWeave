import { parseLatexSource } from '../core/source.js';
import { checkString, limits, row } from '../core/tree.js';
import { readInput, reviewInput } from '../core/model.js';
import { project } from '../session/projection.js';
import { scan } from '../files/environments.js';

const $ = id=>document.getElementById(id);
const begin='\\begin{aligned}', end='\\end{aligned}';
const items=node=>node.type==='row' ? node.children : [node];

// Use the file editor's row boundaries, including escaped ampersands and
// nested cases. Never rewrite a numbered environment or a reference.
function rowsOf(body) {
  const full='\\begin{align*}'+body+'\\end{align*}';
  const {environments,issue}=scan(full);
  const env=environments[0];
  if(issue || !env || env.end!==full.length || env.rows.some(r=>r.label || r.tag || r.suppressed)) {
    throw Error('Проверьте группы и команды LaTeX. Метки и нумерацию правьте в исходнике.');
  }
  return env.rows.map(({start,end,alignments})=>({
    line:full.slice(start,end), marks:alignments.map(at=>at-start),
  }));
}

export function transformationSource(lines,sign='=') {
  checkString(lines);
  const input=lines.split(/\r\n?|\n/);
  if(input.length>limits.cells/2) throw Error('Слишком много строк преобразования.');
  const expected=[];
  const rows=input.map((line,i)=>{
    const fail=message=>{throw Error('Строка '+(i+1)+'. '+message);};
    if(!line.trim()) fail('Введите выражение.');
    const rows=rowsOf(line);
    if(rows.length!==1) fail('Разделяйте строки клавишей Enter.');
    const {marks}=rows[0];
    if(marks.length>1 || sign==='manual' && !marks.length) fail('Поставьте один & перед нужным знаком.');
    const [old]=marks;
    const plain=marks.length ? line.slice(0,old)+line.slice(old+1) : line;
    const parsed=parseLatexSource(plain);
    if(!parsed.tree || parsed.warnings.length) fail(parsed.warnings[0] || 'Проверьте запись.');
    // Only operators at the outer level can be alignment points. Inspect
    // original ranges so an index, text literal or bracket stays intact.
    const parts=items(parsed.tree);
    const operators=parts.filter(n=>n.kind==='operator').map(n=>({
      node:n, value:n.value, at:parsed.rangeOf(n,'utf16')?.start,
    })).filter(op=>op.at!==undefined);
    const marked=marks.length && operators.find(op=>op.at>=old && !plain.slice(old,op.at).trim());
    if(marks.length && !marked) fail('Поставьте & перед знаком вне скобок и индексов.');
    const point=sign==='manual' ? marked : operators.find(op=>op.value===(sign==='-'?'−':sign));
    if(!point) fail('Нет выбранного знака. Для переноса используйте ручную разметку.');
    const split=parts.indexOf(point.node);
    expected.push([row(parts.slice(0,split)),row(parts.slice(split))]);
    const at=sign==='manual' ? old : point.at;
    let left=plain.slice(0,at);
    if(/^\s*(?:\*|\[)/.test(left)) left='{'+left+'}';
    return left+'&'+plain.slice(at);
  });
  const result=begin+rows.join('\\\\')+end;
  const parsed=readInput(result,'latex');
  const review=reviewInput(parsed);
  if(!review.ready) throw Error(review.error);
  const tree=parsed.tree;
  if(!tree.aligned || tree.rows.length!==rows.length || tree.rows.some((r,i)=>
    JSON.stringify(r)!==JSON.stringify(expected[i]))) {
    throw Error('При выравнивании меняются группы. Проверьте знаки и скобки в исходнике.');
  }
  return result;
}

export function attachTransformations({session,checkpoint,open,update,source}) {
  $('transformations').onclick=()=>{
    if(session.composing) return;
    const current=checkpoint();
    const {draft,view}=session.current;
    open('Блок преобразований',
      '<label for="transformLines">Строки LaTeX</label>'+
      '<textarea id="transformLines" rows="5" spellcheck="false" aria-describedby="transformHelp transformError" placeholder="x_i = (a+b)^2&#10;= a^2+2ab+b^2"></textarea>'+
      '<label for="transformSign">Выравнивать по знаку </label>'+
      '<select id="transformSign"><option>=</option><option>+</option><option value="-">−</option><option>&lt;</option><option>&gt;</option><option value="manual">Вручную по &amp;</option></select>'+
      '<p id="transformHelp">Enter добавляет строку. Выбирается первый знак вне скобок. Для переноса длинного выражения выберите ручной режим и поставьте &amp; перед знаком в каждой строке, например x&amp;=a и &amp;+b.</p>'+
      '<p>Блок заменит формулу. Ctrl + Z вернёт исходник. После вставки в Word сверьте выравнивание.</p>'+
      '<div id="transformError" role="alert"></div><button id="transformApply" class="primary">Применить</button>');
    const lines=$('transformLines'), sign=$('transformSign'), error=$('transformError');
    try {
      const latex=project(draft,'latex');
      lines.value=latex.text;
      if(draft.tree?.aligned && latex.text.trim().startsWith(begin) && latex.text.trim().endsWith(end)) {
        const rows=rowsOf(latex.text.trim().slice(begin.length,-end.length));
        // A physical source break is ordinary whitespace within one TeX row.
        // Never reinterpret it as an additional alignment row.
        if (rows.some(row=>/(?:^|[^\\])(?:\\\\)*%/.test(row.line))) throw Error('Для строк с комментариями используйте точечную правку файла.');
        lines.value=rows.map(r=>r.line.trim().replace(/\r\n?|\n/g,' ')).join('\n');
        sign.value='manual';
      }
      error.textContent=latex.warnings.join(' ');
    } catch (failure) {
      error.textContent=failure.message;
      $('transformApply').disabled=true;
    }
    lines.focus();
    $('transformApply').onclick=()=>{
      if(!current() || view!==session.current.view) {
        error.textContent='Формула изменилась. Откройте блок заново.';
        return;
      }
      try {
        const result=transformationSource(lines.value,sign.value);
        if(result!==draft.source || draft.format!=='latex') {
          session.edit(result,false,'latex');
          update();
        }
      } catch (failure) {
        error.textContent=failure.message;
        lines.focus();
        return;
      }
      $('dialog').close();
      source.focus();
    };
  };
}
