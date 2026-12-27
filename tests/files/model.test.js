import test from 'node:test';
import assert from 'node:assert/strict';
import {limits} from '../../src/core/tree.js';
import {office,strictOffice,mathML} from '../../src/core/xml.js';
import {makeDraft} from '../../src/ui/model.js';
import {maxBytes,previewExport,previewFile,readLocalFile,types} from '../../src/files/model.js';

const read = (text,extension='.tex',choice) => previewFile({text,extension},choice);
const file = (text,name='example.tex') => new File([text],name);
const fraction = '\\frac{\\sqrt{p+3}}{q-5}';
const system = '\\begin{cases}u+v&=8\\\\u-v&=2\\end{cases}';
const run = '<m:r><m:t>k</m:t></m:r>';
const wrapped = '<m:oMath xmlns:m="' + office + '"><m:box><m:e>' + run + '</m:e></m:box></m:oMath>';
const xml = body => '<math xmlns="' + mathML + '">' + body + '</math>';

test('UTF-8, BOM, пробелы, кириллица и оба вида переноса строки', async () => {
  const text = '  \\text{предел}\t% пояснение\r\n + \\pi\n ';
  const input = await readLocalFile(file('\uFEFF'+text,'предел.TeX'));
  assert.deepEqual(input,{text,extension:'.tex'});
  const data = previewFile(input);
  assert.equal(data.text,text);
  assert.match(data.warnings.join(' '),/Комментарии/);
  const out = previewExport(makeDraft(text,'latex'),'latex');
  assert.match(out.text,/предел/);
  assert.doesNotMatch(out.text,/пояснение/);
  assert.match(out.warnings.join(' '),/Комментарии/);
});

test('До чтения проверяются расширение и размер. После чтения проверяются длина и кодировка', async () => {
  const never = async () => assert.fail('Не вызываем arrayBuffer');
  await assert.rejects(readLocalFile({name:'one.tex',size:maxBytes+1,arrayBuffer:never}),/длинн/i);
  await assert.rejects(readLocalFile({name:'one.xml.docx',size:1,arrayBuffer:never}),/Выберите файл/);
  await assert.rejects(readLocalFile({name:'one.tex',size:1,arrayBuffer:async()=>new ArrayBuffer(2)}),/изменился/);
  await assert.rejects(readLocalFile({name:'one.tex',size:1,arrayBuffer:async()=>{throw Error('private-path');}}),/недоступен/);
  for (const bad of [new Uint8Array([0xff,0xfe,65,0]),new Uint8Array([0xc3]),'x\0+\0y']) {
    await assert.rejects(readLocalFile(file(bad)),/UTF-8/);
  }
  for (const bad of ['', ' \n ', '\uFEFF']) await assert.rejects(readLocalFile(file(bad)),/пуст/);
  await assert.rejects(readLocalFile(file('x'.repeat(limits.source+1))),/длинн/i);
  const long = '\u3000'.repeat(limits.source-1) + 'π';
  assert.equal(previewFile(await readLocalFile(file('\uFEFF'+long))).text,long);
  assert.throws(()=>read('x'.repeat(limits.nodes+10)),/слишком много/i);
});

test('Расширение .tex задаёт LaTeX даже без команд. У .txt формат можно уточнить', () => {
  const slash = read('a/b');
  assert.equal(slash.format,'latex');
  assert.equal(slash.tree.children[1].value,'/');
  assert.equal(read('a/b','.txt').tree.type,'fraction');
  assert.equal(read('a/b','.txt','unicodemath').format,'unicodemath');
  assert.equal(read('a/b','.txt','ascii').format,'ascii');
  assert.equal(read('√(x+2)','.txt').format,'unicodemath');
  assert.throws(()=>read('a/b','.txt','latex'),/формат/);
  for(const sample of ['a<b>c','x\\dprime','T=20°','\\(b+c\\)','$$x$$','\\[x\\]','a+\\$']) {
    assert.equal(read(sample).format,'latex',sample);
  }
});

test('Оператор bmod загружается из .tex и сохраняется без расширения списка прочих команд', async () => {
  const source = String.raw`a\bmod b`;
  const input = previewFile(await readLocalFile(file(source,'remainder.tex')));
  assert.equal(input.format,'latex');
  assert.equal(input.text,source);
  assert.deepEqual(input.warnings,[]);
  assert.deepEqual(input.tree.children[1],{type:'symbol',kind:'operator',value:'mod'});
  const draft = makeDraft(input.text,input.format);
  const saved = previewExport(draft,'latex');
  assert.equal(saved.text,source);
  assert.deepEqual(saved.warnings,[]);
  const reopened = previewFile(await readLocalFile(file(saved.text,'saved.tex')));
  assert.deepEqual(reopened.tree,input.tree);
  assert.match(previewExport(draft,'mathml').text,/<mo>mod<\/mo>/);
  assert.match(previewExport(draft,'omml').warnings.join(' '),/mod/);
  for (const command of ['bmodExtra','Bmod','unknown','input']) {
    assert.throws(()=>read(source+'+\\'+command+'{q}'),/исполняемых команд/);
  }
});

test('Из дроби и системы получаются пять самостоятельных файлов с повторным разбором', async () => {
  for (const source of [fraction,system]) {
    const draft = makeDraft(source,'latex',{context:'test-only-context'});
    const original = structuredClone(draft);
    for (const [format,type] of Object.entries(types)) {
      const result = previewExport(draft,format);
      assert.equal(result.format,format);
      assert.doesNotMatch(result.text,/test-only-context|documentclass|begin\{document\}/);
      if (format==='omml') assert.equal(result.text.match(/<m:oMath\b/g)?.length,1);
      const input = await readLocalFile(file(result.text,'one'+type.suffix));
      const loaded = previewFile(input,format);
      assert.deepEqual(loaded.tree,result.tree);
      assert.equal(loaded.tree.type,draft.tree.type);
      assert.equal(loaded.text,result.text);
    }
    assert.deepEqual(draft,original);
  }
});

test('Текстовое обозначение цены допустимо. Непроверяемый перевод остаётся заблокированным с пояснением', () => {
  const price = makeDraft('\\text{цена \\$}','latex');
  for (const format of ['ascii','unicodemath']) {
    assert.equal(previewExport(price,format).tree.value,'цена $');
  }
  const special = makeDraft('⨋x','latex');
  assert.throws(()=>previewExport(special,'latex'),/Выберите другой формат.*mathop/);
  assert.match(previewExport(special,'mathml').text,/⨋/);
});

test('Видимое выражение MathML и его исходник с аннотацией остаются различимы', () => {
  const text = '<?xml version="1.0" encoding="UTF-8"?>\n' + xml(
    '<semantics><mfrac><mi>p</mi><mi>q</mi></mfrac>' +
    '<annotation encoding="StarMath 5.0">p over q</annotation></semantics>');
  for (const extension of ['.mml','.xml']) {
    const result = read(text,extension);
    assert.equal(result.format,'mathml');
    assert.equal(result.tree.type,'fraction');
    assert.equal(result.text,text);
    assert.match(result.warnings.join(' '),/аннотации/);
  }
  const out = previewExport(makeDraft(text,'mathml'),'mathml');
  assert.doesNotMatch(out.text,/annotation|StarMath/);
  assert.match(out.warnings.join(' '),/аннотации/);
});

test('OMML с одной формулой, предупреждение о группировке и потери при переводе', () => {
  for (const ns of [office,strictOffice]) {
    const one = '<m:oMathPara xmlns:m="'+ns+'"><m:oMath>'+run+'</m:oMath></m:oMathPara>';
    assert.equal(read(one,'.xml').format,'omml');
  }
  const imported = read(wrapped,'.xml');
  assert.equal(imported.text,wrapped);
  assert.match(imported.warnings.join(' '),/группировк/);
  assert.match(previewExport(makeDraft(wrapped,'omml'),'latex').warnings.join(' '),/группировк/);
  const color = makeDraft('\\textcolor[HTML]{BB3333}{\\mathbf{x}}','latex');
  for(const type of ['unicodemath','ascii']) assert.match(previewExport(color,type).warnings.join(' '),/цвет/);
  assert.match(read('\\frac{x}{q-}').warnings.join(' '),/знаменатель/);
});

test('Отказ для исполняемых команд, документа, нескольких фрагментов, неполной и неверной записи', () => {
  const blocked = [
    '\\documentclass{article}\\begin{document}$x$\\end{document}',
    '\\begin{document}x\\end{document}', '\\newcommand{\\foo}{1}', '\\foo{1}',
    '\\input{private}', '\\write18{1}', '\\csname foo\\endcsname', '\\def\\x{3}',
    '\\href{https://example.invalid}{x}', '\\includegraphics{image}', '\\directlua{x}',
    '\\begin{cases}u&=2\\end{matrix}', '\\begin{verbatim}a\\end{verbatim}',
    '$a$ $b$', '\\(a\\)\\(b\\)', '\\frac{x}{}', '\\sqrt{}','\\placeholder{}',
    'x^', '<script/>', '<math><mi>k</mi></math>', '<img src="local">',
  ];
  for (const sample of blocked) assert.throws(()=>read(sample),Error,sample);
  for (const sample of ['\\input{foo}', '<math><mi>k</mi></math>', '\\unknown']) {
    assert.throws(()=>read(sample,'.txt'),Error,sample);
  }
  assert.throws(()=>previewExport(makeDraft('\\frac{x}{}','latex'),'latex'));
  assert.throws(()=>previewExport(makeDraft('a','latex'),'word'));
  assert.throws(()=>read('x','.__proto__'));
});

test('Неверные корни, внешние ресурсы, инструкции, метаданные и подмена расширения отклоняются', () => {
  const bad = [
    'x+1', '<math>', '<word/>','<math><mi>y</mi></math><math><mi>k</mi></math>',
    '<math xmlns="urn:fake"><mi>y</mi></math>','<math><math><mi>k</mi></math></math>',
    '<w:document xmlns:w="urn:test"/>','<m:oMath xmlns:m="urn:unexpected">'+run+'</m:oMath>',
    '<m:oMathPara xmlns:m="'+office+'"><m:oMath>'+run+'</m:oMath><m:oMath>'+run+'</m:oMath></m:oMathPara>',
    '<!DOCTYPE math SYSTEM "https://example.invalid/">'+xml('<mi>x</mi>'),
    '<?xml version="1.0" encoding="windows-1251"?>'+xml('<mi>k</mi>'),
    '<?xml-stylesheet href="file:local"?>'+xml('<mi>x</mi>'),
    xml('<mi href="test">k</mi>'), xml('<mi style="x">y</mi>'), xml('<mi onload="x">z</mi>'),
    xml('<mi xmlns:r="urn:fake" r:asset="other">k</mi>'), xml('<mglyph src="test"/>'),
    xml('<semantics><mi>k</mi><annotation-xml><script/></annotation-xml></semantics>'),
    xml('<semantics><mi>k</mi><annotation src="hidden">data</annotation></semantics>'),
    xml('<semantics><mi>k</mi><mi>y</mi></semantics>'),
    xml('<mi>x</mi><unexpected>note</unexpected>'),
    xml('<mtext>\\include{chapter}</mtext>'),
  ];
  for (const text of bad) assert.throws(()=>read(text,'.xml'),Error,text);
  assert.throws(()=>read(wrapped,'.mml'));
});
