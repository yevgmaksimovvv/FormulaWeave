import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import { makeDraft, prepareCopy, exportDraft, project, formats } from '../../src/ui/model.js';
import { createSession } from '../../src/ui/session.js';
import { describe } from '../../src/ui/description.js';

const latex=String.raw`\frac{\sqrt{x+1}}{y-2}`;
const sample=makeDraft(latex);
const sampleTree=sample.tree;

test('автоопределение пяти форматов сохраняет исходную запись и дерево',()=>{
  for(const format of Object.keys(formats)) {
    const source='  '+serializeFormula(sampleTree,format).text+'\n';
    const draft=makeDraft(source);
    assert.equal(draft.format,format);
    assert.deepEqual(draft.tree,sampleTree);
    assert.equal(draft.source,source);
    assert.equal(draft.ready,true);
    for(const to of Object.keys(formats)) {
      const shown=project(draft,to);
      assert.deepEqual(parseFormula(shown.text,to).tree,sampleTree);
      assert.equal(project(draft,'auto').text,source);
    }
  }
});

test('простой обмен даёт встроенное уравнение для Word и обёрнутый LaTeX для Docs',()=>{
  const word=prepareCopy(sample,'word'), docs=prepareCopy(sample,'docs');
  assert.equal(docs.text,`\\(${latex}\\)`);
  assert.deepEqual(docs.warnings,[]);
  assert.deepEqual(word.warnings,[]);
  const xml=prepareCopy(sample,'mathml').text;
  assert.match(xml,/^<math [^>]+ display="block">/);
  assert.equal(word.text,xml.replace('display="block"','display="inline"'));
  assert.deepEqual(parseFormula(word.text).tree,sampleTree);
  const supplied=prepareCopy(sample,'word',tree=>({target:'word',...serializeFormula(tree,'mathml')}));
  assert.equal(supplied.text,word.text);
  const embedded=makeDraft('\\text{display="block"}','latex');
  const before=prepareCopy(embedded,'mathml').text, after=prepareCopy(embedded,'word').text;
  assert.equal(before,after.replace('display="inline"','display="block"'));
});

test('цель получает только копию проверенного дерева и сохраняет предупреждение импорта',()=>{
  const imported=makeDraft('формула из документа','latex',{tree:sampleTree,warnings:['Проверьте начертание.']});
  const result=prepareCopy(imported,'docs',(tree,target)=>{
    assert.deepEqual(tree,sampleTree);
    tree.numerator.body.children[0].value='z';
    return {text:'test',target,warnings:['Проверьте начертание.','Проверьте цвет.']};
  });
  assert.equal(imported.tree.numerator.body.children[0].value,'x');
  assert.deepEqual(result.warnings,['Проверьте начертание.',
    'Обработчик копирования сообщил о возможных потерях. Сверьте запись с исходником.']);
  assert.throws(()=>prepareCopy(imported,'word',()=>({text:'x',target:'docs',warnings:[]})),/результат/);
  assert.throws(()=>prepareCopy(imported,'html'),/цель/);
});

test('визуальное представление строится заново, незнакомые команды остаются текстом',()=>{
  const draft=makeDraft('\\unknown{a}','latex');
  assert.ok(draft.warnings.some(w=>w.includes('Неизвестная')));
  assert.equal(draft.source,'\\unknown{a}');
  assert.doesNotMatch(draft.preview,/\\unknown/);
  const markup=makeDraft('<math><mi extra="property">x</mi></math>');
  assert.equal(markup.preview,'x');
  assert.ok(markup.warnings.length);
  assert.doesNotMatch(prepareCopy(markup,'mathml').text,/extra|property/);
  const color=makeDraft('\\textcolor[HTML]{A32754}{q}');
  assert.equal(color.preview,'\\textcolor{#A32754}{q}');
  assert.ok(project(color,'ascii').warnings.some(w=>w.includes('цвет')));
  assert.ok(prepareCopy(color,'docs').warnings.length);
  assert.match(prepareCopy(color,'mathml').text,/mathcolor="#A32754"/);
});

test('разметка, управляющие команды, DTD и повреждённый XML не попадают в поле',()=>{
  for(const source of [
    '<html><body>x</body></html>','<img src=x>','<math><mglyph src="abc"/></math>',
    '<math><script>1</script></math>','<!DOCTYPE math><math/>','<?data x?><math/>','<math><mi>&bad;</mi></math>',
    '\\href{https://example.invalid}{x}','\\includegraphics{image}','\\htmlStyle{a}{b}',
    '\\input{test}','\\def\\m{a}','\\newcommand{\\a}{a}','\\write18{1}','\\class{demo}{q}',
    '\\unicode{65}','x'.repeat(131073),'\u0000',
  ]) assert.throws(()=>makeDraft(source),/[А-Яа-я]/);
  assert.throws(()=>makeDraft('q','auto',{tree:{type:'script src=x'}}),/Неизвестный/);
});

test('матрица отличает намеренно пустую ячейку от незаполненного аргумента',()=>{
  const matrix=makeDraft('\\begin{pmatrix}1&\\\\3&4\\end{pmatrix}');
  assert.equal(matrix.kind,'notice');
  assert.ok(matrix.ready);
  assert.ok(prepareCopy(matrix,'latex').warnings.some(w=>w.includes('пустые ячейки')));
  assert.equal(makeDraft('matrix(0,?;1,2)','ascii').kind,'ready');
  assert.equal(makeDraft('matrix(,;,)','ascii').kind,'notice');
  const slots=makeDraft('\\frac{\\sqrt{\\placeholder{}}}{\\placeholder{}}','mathlive');
  assert.equal(slots.slots,2);
  assert.equal(slots.preview,slots.source);
  assert.ok(!slots.ready);
  for(const [source,part] of [
    ['\\frac{}{y}','числител'],['\\frac{x}{}\\ne0','знаменател'],['\\sqrt{}','корнем'],
    ['\\sqrt[3]{}','корнем'],['\\frac{\\sqrt{}}{\\placeholder{}}','корнем'],
    ['\\frac{\\placeholder{}}{}','знаменател'],['\\frac{x}{\\,}','знаменател'],
    ['\\begin{matrix}1&\\\\\\frac{a}{}&4\\end{matrix}','знаменател'],
    ['(x)/()','знаменател'],['()/(y)','числител'],['sqrt()','корнем'],
    ['x^{}','верхний индекс'],['x_{}','нижний индекс'],
    ['<math><mfrac><mi>x</mi><mrow/></mfrac></math>','знаменател'],
  ]) {
    const item=makeDraft(source);
    assert.match(item.error,new RegExp(part),source);
    assert.equal(item.ready,false);
    assert.throws(()=>prepareCopy(item,'docs'),new RegExp(part));
    assert.throws(()=>exportDraft(item,'omml'),new RegExp(part));
  }
});

test('незаполненная строка предела блокирует запись, обычная пустая ячейка допустима',()=>{
  for(const [text,part] of [
    [String.raw`\sum_{\substack{\\p}}^m a`,/строку 1/],
    [String.raw`\sum_{\substack{p\\}}^m a`,/строку 2/],
    [String.raw`\sum_{\begin{gathered}p\\\\q\end{gathered}}^m a`,/строку 2/],
    [String.raw`\sum_{\substack{r=1\\\frac{a}{}}}^m a`,/знаменател/],
  ]) {
    const draft=makeDraft(text,'latex');
    assert.equal(draft.source,text);
    assert.equal(draft.ready,false);
    assert.throws(()=>exportDraft(draft,'omml'),part);
    assert.throws(()=>prepareCopy(draft,'mathml'),part);
  }
  const slot=makeDraft(String.raw`\sum_{\substack{v\\\placeholder{}}}^n q`);
  assert.equal(slot.kind,'slots');
  assert.equal(slot.ready,false);
  assert.match(slot.preview,/\\placeholder\{\}/);
  assert.ok(makeDraft(String.raw`\sum_{\begin{matrix}p\\{}\end{matrix}}^m a`).ready);
});

test('исходная запись многострочного предела переживает смену формата и отмену правки',()=>{
  const initial=String.raw`\sum_{ \substack{u=4\\u\ne b} }^m u`;
  const session=createSession();
  session.setDraft(initial);
  const draft=session.current.draft;
  assert.ok(draft.ready);
  assert.match(draft.preview,/\\begin\{gathered\}/);
  assert.match(describe(draft.tree),/Нижний индекс.*Строка 1.*Строка 2.*Конец нижнего индекса/);
  assert.doesNotMatch(describe(draft.tree),/матриц/);
  for(const format of ['omml','mathml','latex','auto']) {
    session.selectFormat(format);
    assert.equal(session.current.draft.source,initial);
  }
  session.edit(draft.preview.replace('neq b','neq t'),true);
  assert.match(session.current.draft.source,/\\substack.*\\neq t/);
  assert.deepEqual(session.current.draft.tree,parseFormula(initial.replace('ne b','ne t')).tree);
  assert.ok(session.undo());
  assert.equal(session.current.draft.source,initial);
});

test('необязательный перенос перед концом gathered не препятствует экспорту',()=>{
  const rows=String.raw`\begin{gathered}j>1\\j<5\\\end{gathered}`;
  for(const input of [rows,'\\sum_{'+rows+'}^m t']) {
    const draft=makeDraft(input);
    assert.ok(draft.ready);
    assert.equal(draft.slots,0);
    assert.deepEqual(parseFormula(exportDraft(draft,'omml').text).tree,draft.tree);
    assert.equal((draft.tree.sub??draft.tree).rows.length,2);
  }
});

test('удаление последней буквы в визуальной строке сохраняет место и запрещает экспорт до заполнения',()=>{
  const initial=String.raw`\begin{gathered}v\\u\\w\end{gathered}`;
  const deleted=String.raw`\begin{gathered}v\\ u\\ \end{gathered}`;
  for(const wrap of [body=>body,body=>'a^{'+body+'}',body=>'\\sum_{'+body+'}^m j',body=>'\\prod^{'+body+'}_m j']) {
    const session=createSession();
    session.setDraft(wrap(initial),'latex');
    session.edit(wrap(deleted),true);
    const checkMissing=()=>{
      const draft=session.current.draft;
      assert.equal(draft.ready,false);
      assert.match(draft.error,/строку 3/);
      assert.match(describe(draft.tree),/Строк 3.*Строка 3\. пусто/);
      assert.deepEqual(parseFormula(draft.source,'latex').tree,draft.tree);
      for (const format of ['omml','mathml','latex']) {
        assert.throws(()=>exportDraft(draft,format),/строку 3/);
        assert.throws(()=>prepareCopy(draft,format),/строку 3/);
      }
    };
    checkMissing();
    assert.ok(session.undo());
    assert.equal(session.current.draft.source,wrap(initial));
    assert.ok(session.redo());
    checkMissing();
    const repaired=wrap(initial.replace('w','k'));
    session.edit(repaired,true);
    const output=exportDraft(session.current.draft,'omml');
    assert.deepEqual(parseFormula(output.text,'omml').tree,parseFormula(repaired,'latex').tree);
    assert.ok(session.undo());
    checkMissing();
  }
});

test('загрузка MathLive через API уточняет только неявную пустую строку',()=>{
  const rows=String.raw`\begin{gathered}v\\k\\ \end{gathered}`;
  const explicit=String.raw`\begin{gathered}v\\k\\{} \end{gathered}`;
  const session=createSession();
  for(const wrap of [
    body=>body, body=>'\\sum_{'+body+'}^m a', body=>'\\prod^{'+body+'}_j a',
    body=>'t_{'+body+'}', body=>'  \\['+body+'\\]  ', body=>'\\frac{'+body+'}{b}',
    body=>'\\text{test\\\\\\end{gathered}}+'+body, body=>'\\mleft.'+body+'\\mright.^23',
    body=>'\\sum_{'+body+'}^{\\placeholder{}}a', body=>body+'+'+body,
  ]) {
    const raw=wrap(rows), wanted=wrap(explicit);
    const tree=parseFormula(raw,'mathlive').tree;
    for (const [format,options] of [['mathlive',{}],['mathlive',{tree}],['latex',{tree}],['auto',{tree}]]) {
      session.setDraft(raw,format,options);
      const {draft}=session.current;
      assert.equal(draft.source,wanted);
      assert.deepEqual(draft.tree,tree);
      assert.ok(!draft.ready);
      assert.match(draft.error,/строку 3/);
      session.setDraft(draft.source,draft.format);
      assert.deepEqual(session.current.draft.tree,tree);
      assert.ok(!session.current.draft.ready);
      session.edit(draft.source.replace('v','z'));
      assert.match(session.current.draft.error,/строку 3/);
      assert.deepEqual(session.current.draft.tree,parseFormula(wanted.replace('v','z'),'latex').tree);
    }
  }
});

test('однозначный исходник, шаблон, комментарий и знак умножения сохраняют написание',()=>{
  const tex=String.raw;
  for (const input of [
    tex`\begin{gathered}j\\k\end{gathered}`,tex`\sum_{\substack{t\\}}^m a`,
    tex`\begin{gathered}p\\{*b}\\{}\end{gathered}`,
    tex`\sum_{\begin{gathered}j\\k\\{}\end{gathered}}^\placeholder{} i`,
    tex`\begin{cases}a&b\\c&d\\\end{cases}`,tex`\begin{matrix}p&q\\x&y\\\end{matrix}`,
    tex`\text{текст\\\end{gathered}}+\substack{q\\}`,tex`\mleft.x\mright.^23`,
  ]) assert.equal(makeDraft(input,'mathlive').source,input);
  const annotated=tex`\begin{gathered}x\ast y\\{*p}\\% сохранить \\ и \end{gathered}
 \end{gathered}`;
  const item=makeDraft(annotated,'mathlive');
  assert.equal(item.source,annotated.replace('% сохранить','{}% сохранить'));
  assert.deepEqual(parseFormula(item.source,item.format).tree,item.tree);
  assert.equal(makeDraft(annotated,'latex').source,annotated);
  const unrelated=parseFormula(tex`\substack{a\\}`,'latex').tree;
  assert.equal(makeDraft(annotated,'mathlive',{tree:unrelated}).source,annotated);
  assert.equal(makeDraft('произвольная подпись','latex',{tree:item.tree}).source,'произвольная подпись');
  assert.throws(()=>makeDraft(tex`\substack{r\\*s}`,'mathlive'),/перенос/);
});

test('повторная загрузка проекций с пустым последним условием сохраняет запрет экспорта',()=>{
  const input=String.raw`\sum_{\begin{gathered}j\\k\\\end{gathered}}^m a`;
  const original=makeDraft(input,'mathlive');
  for(const format of ['latex','mathlive','unicodemath','ascii','omml']) {
    const saved=serializeFormula(original.tree,format);
    const draft=makeDraft(saved.text,format);
    assert.deepEqual(draft.tree,original.tree,format);
    assert.deepEqual(makeDraft(draft.source,draft.format).tree,draft.tree,format);
    assert.throws(()=>exportDraft(draft,'omml'),/строку 3/);
  }
  const output=serializeFormula(original.tree,'mathml');
  assert.match(output.warnings.join(' '),/структура/);
  const table=makeDraft(output.text,'mathml');
  assert.equal(table.tree.sub.layout,'matrix');
  assert.deepEqual(table.tree.sub.rows,original.tree.sub.rows);
  assert.deepEqual(makeDraft(table.source,table.format).tree,table.tree);
});

test('переключение, правка производной записи, возврат к цветному оригиналу и Undo',()=>{
  const session=createSession();
  const original='  \\textcolor[HTML]{A32754}{q}  ';
  session.setDraft(original,'auto',{context:'object-7'});
  const version=session.revision;
  session.selectFormat('ascii');
  assert.equal(session.revision,version);
  assert.equal(session.current.draft.source,original);
  session.edit('q+1');
  assert.ok(session.current.saved);
  assert.equal(session.current.draft.context,'object-7');
  session.restore();
  assert.equal(session.current.draft.source,original);
  assert.equal(session.current.draft.tree.color,'#A32754');
  session.undo();
  assert.equal(session.current.draft.source,'q+1');
  session.redo();
  session.setDraft(latex,'latex');
  assert.equal(session.current.draft.context,null);
  session.undo();
  assert.equal(session.current.draft.context,'object-7');
  assert.equal(session.current.draft.source,original);
});

test('неудачный импорт атомарен, ошибка ручного ввода видна и обратима',()=>{
  const session=createSession();
  session.setDraft(latex);
  const before=session.current, revision=session.revision;
  assert.throws(()=>session.setDraft('<math><mi></math>'));
  assert.equal(session.current,before);
  assert.equal(session.revision,revision);
  session.edit('\\frac{');
  assert.equal(session.current.draft.source,'\\frac{');
  assert.equal(session.current.draft.tree,null);
  assert.ok(!session.current.draft.ready);
  session.undo();
  assert.deepEqual(session.current.draft.tree,sampleTree);
  session.redo();
  assert.ok(session.current.draft.error);
  session.edit('a+b');
  assert.equal(session.canRedo,false);
  session.clear();
  assert.equal(session.current.draft.kind,'empty');
  session.undo();
  assert.equal(session.current.draft.source,'a+b');
});

test('переходы между панелями используют снимки, правка дерева не меняет чужие объекты',()=>{
  const session=createSession();
  session.setDraft('данные','latex',{context:'doc-1',tree:sampleTree});
  const styled={type:'style',variant:'bold',body:structuredClone(sampleTree),color:null};
  session.setTree(styled);
  styled.variant='italic';
  assert.equal(session.current.draft.tree.variant,'bold');
  const result=exportDraft(session.current.draft,'omml');
  result.tree.variant='normal';
  assert.equal(session.current.draft.tree.variant,'bold');
  assert.equal(session.current.draft.context,'doc-1');
  session.undo();
  assert.equal(session.current.draft.source,'данные');
});

test('описание различает границы вложенных полей и строки матрицы',()=>{
  assert.match(describe(sampleTree),/Числитель.*Под корнем.*икс плюс 1.*Конец корня.*Конец числителя.*Знаменатель.*игрек минус 2.*Конец знаменателя/);
  assert.match(describe(makeDraft('matrix(x_1,y^2;3,)','ascii').tree),
    /Начало матрицы.*Нижний индекс.*Конец нижнего индекса.*Верхний индекс.*Строка 2.*Столбец 2. пусто.*Конец матрицы/);
});
test('для уравнения Word открывается короткая проекция LaTeX с исходным OMML',()=>{
  const xml='  '+serializeFormula(sampleTree,'omml').text+'  ';
  const session=createSession();
  session.setDraft(xml,'omml',{context:'word-selection',viewFormat:'latex'});
  const draft=session.current.draft;
  assert.equal(draft.source,xml);
  assert.equal(draft.format,'omml');
  assert.equal(session.current.view,'latex');
  assert.equal(project(draft,session.current.view).text,latex);
  const revision=session.revision;
  session.selectFormat('omml');
  assert.equal(project(draft,session.current.view).text,xml);
  session.selectFormat('latex');
  assert.equal(revision,session.revision);
  session.edit('z',true);
  assert.equal(session.current.draft.context,'word-selection');
  session.undo();
  assert.equal(session.current.view,'latex');
  assert.equal(session.current.draft.source,xml);
  session.setDraft(xml,'auto');
  assert.equal(session.current.view,'latex');
  assert.throws(()=>session.setDraft(xml,'omml',{viewFormat:'html'}));
  assert.equal(session.current.draft.source,xml);
});
test('составные поля шаблонов не поглощают соседнюю запись или невидимую группу',()=>{
  const existing=String.raw`\left.a+b\right.`;
  const input=existing+String.raw`+\mleft.x\mright.^23`;
  const item=makeDraft(input,'mathlive',{},true);
  assert.equal(item.source,existing+'+x^{2}3');
  assert.equal(item.preview,existing+String.raw`+\mleft.x\mright.^{2}3`);
  assert.deepEqual(item.tree,parseFormula(existing+'+x^{2}3','latex').tree);
  const simple=makeDraft(String.raw`\mleft.x\mright._12`,'mathlive',{},true);
  assert.equal(simple.source,'x_{1}2');
  const grouped=makeDraft(String.raw`\mleft.a+b\mright.^2`,'mathlive',{},true);
  assert.equal(grouped.source,String.raw`\left(a+b\right)^{2}`);
});

test('незавершённое тело отличается от соседнего аргумента в импортированном дереве',()=>{
  for (const expr of ['sin()','\\sin\\left(\\right)','\\lim_{x\\to 0}','\\sum_{k=1}^{n}','\\int_0^1']) {
    assert.equal(makeDraft(expr).ready,false,expr);
  }
  for (const expr of ['sin(x)','\\sin x','\\lim_{x\\to0}(a+b)','\\sum_{j=1}^n j','\\int_0^1 x^2\\,dx']) {
    assert.equal(makeDraft(expr).ready,true,expr);
  }
  for (const expr of ['\\sum_{k=1}^{n}','\\int_0^1','\\lim_{x\\to0}']) {
    const operator=parseFormula(expr,'latex').tree;
    const supplied={type:'row',children:[operator,parseFormula('x').tree]};
    const draft=makeDraft(expr+' x','latex',{tree:supplied});
    assert.ok(draft.ready);
    assert.deepEqual(draft.tree,supplied);
    assert.match(draft.warnings.join(' '),/отдельно/);
    assert.equal(makeDraft(expr,'latex',{tree:operator}).ready,false);
  }
});

test('выделение и правка производного текста не подавляют сообщение о потере структуры',()=>{
  const session=createSession();
  const original='<math><mi>AB</mi><mo>+</mo><mi>x</mi></math>';
  session.setDraft(original,'mathml');
  const before=session.current.draft;
  assert.equal(before.tree.children[0].value,'AB');
  assert.match(before.previewWarnings.join(' '),/структур/);
  session.edit('AB+x+1',true);
  assert.equal(session.current.view,'latex');
  assert.deepEqual(session.current.draft.tree.children.slice(0,2).map(node=>node.value),['A','B']);
  assert.match(prepareCopy(session.current.draft,'mathml').warnings.join(' '),/структур/);
  session.edit('AB+x+2');
  assert.match(prepareCopy(session.current.draft,'mathml').warnings.join(' '),/структур/);
  session.restore();
  assert.equal(session.current.draft.source,original);
  session.undo();
  assert.match(exportDraft(session.current.draft,'omml').warnings.join(' '),/структур/);
});

test('русское описание сохраняет многоточие и различает акценты и варианты греческих букв',()=>{
  assert.equal(describe(makeDraft('\\text{Вес... 1.2 кг}').tree),'Текст «Вес... 1.2 кг»');
  assert.match(describe(makeDraft('\\hat{x}+\\vec{a}').tree),/крышка икс.*стрелка вправо а/);
  assert.match(describe(makeDraft('\\varphi+\\varepsilon+\\phi+\\epsilon').tree),/фи плюс эпсилон плюс фи плюс эпсилон/);
});
