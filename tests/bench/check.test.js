import assert from 'node:assert/strict';
import test from 'node:test';
import { examples, implicit, office, stacked, variants } from '../../bench/cases.mjs';
import { argumentShape, checkCopy, checkLatex, checkOffice, checkSeries } from '../../bench/check.mjs';
import { rotate, stats } from '../../bench/common.mjs';
import { assess, summarize } from '../../bench/flow.mjs';
import { convertFormula } from '../../src/core/index.js';

const sample = Object.fromEntries(examples.map(s => [s.id,s]));
const fragment = '<mfrac><msqrt><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow></msqrt>' +
  '<mrow><mi>y</mi><mo>−</mo><mn>3</mn></mrow></mfrac>';

test('median and nearest-rank p95 leave observations intact, missing data stays missing',() => {
  const values = [4,1,2,9];
  assert.deepEqual(stats(values),{n:4,median:3,p95:9});
  assert.deepEqual(values,[4,1,2,9]);
  assert.equal(stats(Array.from({length:20},(_,i) => i+1)).p95,19);
  assert.deepEqual(stats([]),{n:0,median:null,p95:null});
  assert.throws(() => stats([null]));
  assert.deepEqual(rotate(['a','b','c'],5),['c','a','b']);
});

test('both representations of each reference can be checked',() => {
  assert.equal(examples.length,12);
  for (const s of [...examples,implicit]) {
    assert.equal(checkLatex(s,s.latex),'preserved',s.id);
    assert.equal(checkOffice(s,s.omml),'preserved',s.id);
  }
  assert.equal(checkOffice(sample.power,'<empty/>'),'no-object');
  assert.equal(checkOffice(sample.power,'<doc>'+sample.power.omml.repeat(2)+'</doc>'),'multiple-objects');
  assert.throws(() => checkOffice(sample.power,'<doc>'));
});

test('the core preserves the measured properties of this corpus in both directions',() => {
  for (const s of examples) {
    const xml = convertFormula(s.latex,'latex','omml').text;
    assert.equal(checkOffice(s,xml),'preserved',s.id);
  }
  for (const s of [...examples,implicit]) {
    const tex = convertFormula(s.omml,'omml','latex').text;
    assert.equal(checkLatex(s,tex),'preserved',s.id);
  }
});

test('empty matrix cell, row order and brackets are significant',() => {
  const {padded,matrix} = sample;
  assert.equal(checkOffice(padded,padded.omml.replace('<m:e></m:e>','')),'different');
  assert.equal(checkOffice(padded,padded.omml.replace('<m:e></m:e>','<m:e/>')),'preserved');
  assert.equal(checkOffice(padded,padded.omml.replace(/<m:m>.*<\/m:m>/,'<m:r><m:t>p q r</m:t></m:r>')),'no-grid');
  assert.equal(checkOffice(matrix,matrix.omml.replace('<m:d>','<m:d><m:dPr><m:begChr m:val="["/></m:dPr>')),'different');
  assert.equal(checkLatex(padded,padded.latex.replace('p&','&p')),'different');
  assert.equal(checkLatex(padded,padded.latex.replace('q&r','r&q')),'different');
});

test('a default integral sign is different from an explicitly empty sign',() => {
  const specify = sign => implicit.omml.replace('<m:naryPr>','<m:naryPr><m:chr m:val="' + sign + '"/>');
  assert.equal(checkOffice(implicit,specify('∫')),'preserved');
  assert.equal(checkOffice(implicit,specify('')),'different');
  assert.equal(checkOffice(implicit,specify('∑')),'different');
  assert.equal(checkLatex(implicit,'_{0}^{1}f(t)'),'different');
  assert.equal(checkLatex(implicit,'\\int_0^1 f(t)'),'preserved');
  assert.equal(checkLatex(implicit,'\\int_1^0 f(t)'),'different');
});

test('repairing malformed TeX is not evidence that the submitted groups were intact',() => {
  const {fraction,power,padded} = sample;
  for (const [s,t] of [
    [fraction,fraction.latex.slice(0,-1)], [power,power.latex+'}'],
    [padded,padded.latex.replace('\\end{matrix}','')],
    [padded,padded.latex.replace('\\end{matrix}','\\end{pmatrix}')],
    [padded,padded.latex.replace('p&','{p&') + '}'],
  ]) assert.equal(checkLatex(s,t),'invalid');
});

test('comments are outside the measured grammar, escaped percent remains printable',() => {
  const s = sample.fraction;
  for (const suffix of ['%', '%hidden', '%hidden\n', '\\\\%']) {
    assert.equal(checkLatex(s,s.latex + suffix),'invalid');
  }
  const literal = {latex:'50\\%'};
  assert.equal(checkLatex(literal,literal.latex),'preserved');
  assert.equal(checkLatex(literal,literal.latex + '%hidden'),'invalid');
});

test('extra text in an OMML property or outside an m:t cannot disappear',() => {
  const s = sample.fraction;
  for (const changed of [
    s.omml.replace('<m:num>','<m:num>x+'),
    s.omml.replace('<m:r>','<m:r><![CDATA[42+]]>'),
    s.omml.replace('<m:r>','<m:r><m:unknown>42+</m:unknown>'),
    s.omml.replace('<m:radPr>','<m:radPr><m:r><m:t>42+</m:t></m:r>'),
    s.omml.replace('<m:t>x','<m:t><m:unknown>x</m:unknown>'),
  ]) assert.equal(checkOffice(s,changed),'invalid');
});

test('separate diagnostics keep an explicit integral and alternate sine inputs out of the denominator',() => {
  assert.equal(variants.latex.length,3);
  for (const {sample:s} of variants.latex) {
    const xml = convertFormula(s.latex,'latex','omml').text;
    assert.equal(checkOffice(sample.function,xml),'preserved');
    assert.equal(argumentShape(xml),'delimiter');
  }
  const fn = sample.function.omml;
  for (const [text,shape] of [['(','opening-only'],['(θ)','text-parentheses']]) {
    assert.equal(argumentShape(fn.replace(/<m:d>.*<\/m:d>/,'<m:r><m:t>'+text+'</m:t></m:r>')),shape);
  }
  assert.equal(argumentShape(sample.fraction.omml),'no-function');
  assert.equal(variants.omml.length,2);
  for (const {sample:s} of variants.omml) assert.equal(checkOffice(implicit,s.omml),'preserved');
});

test('two rows in the lower limit accept equation arrays and one-column matrices',() => {
  for (const xml of [stacked.omml,stacked.alternate]) {
    assert.equal(checkOffice(stacked,xml),'preserved');
    assert.equal(checkOffice(stacked,xml.replace('i≠k','i=k')),'different');
  }
  assert.equal(checkOffice(stacked,stacked.omml.replace('i=1','\\substack')),'literal');
  assert.equal(checkOffice(stacked,stacked.omml.replace('</m:e><m:e>','')),'different');
});

test('same characters can conceal a wrong argument, group or style',() => {
  const {sum,log,styled,fraction,cuberoot} = sample;
  const outside = sum.omml.replace(/<m:e>(<m:sSup>.*<\/m:sSup>)<\/m:e><\/m:nary>/,'<m:e/></m:nary>$1');
  assert.equal(checkOffice(sum,outside),'outside');
  assert.equal(checkOffice(sum,outside.replace('∑','∫')),'different');
  assert.equal(checkOffice(styled,styled.omml.replace('val="b"','val="p"')),'style');
  const linear = log.omml.replace('<m:func><m:fName>','').replace('</m:fName><m:e>','').replace('</m:e></m:func>','');
  assert.equal(checkOffice(log,linear),'grouping');
  assert.equal(checkOffice(fraction,fraction.omml.replace('<m:deg></m:deg>','')),'preserved');
  assert.equal(checkOffice(cuberoot,cuberoot.omml.replace('<m:rad>','<m:rad><m:radPr><m:degHide/></m:radPr>')),'different');
});

test('a series cannot quietly shift positions or drop a missing equation',() => {
  const wrap = rows => '<doc xmlns:m="'+office+'">'+ rows.map(s => s.omml).join('') +'</doc>';
  assert.ok(checkSeries(examples,wrap(examples)).every(r => r.result === 'preserved'));
  assert.ok(checkSeries(examples,wrap(rotate(examples,1))).every(r => r.result !== 'preserved'));
  assert.throws(() => checkSeries(examples,wrap(examples.slice(1))),/got 11/);
});

test('the copied fraction and a standalone MathML wrapper are distinct observations',() => {
  const full = '<math xmlns="http://www.w3.org/1998/Math/MathML">'+fragment+'</math>';
  assert.deepEqual(checkCopy(full),{correct:true,standalone:true});
  assert.deepEqual(checkCopy(fragment),{correct:true,standalone:false});
  assert.equal(checkCopy(fragment.replace('3','2')).correct,false);
  assert.equal(checkCopy(fragment.replaceAll('msqrt','mrow')).correct,false);
  for (const width of ['0','0em','0.0pt','-0px']) {
    assert.equal(checkCopy(fragment.replace('<mfrac>','<mfrac linethickness="'+width+'">')).correct,false);
  }
  for (const extra of ['<mspace width="5em"/>','<mo>&#x2062;</mo>','<mtext/>']) {
    assert.equal(checkCopy(fragment.replace('<mfrac>','<mfrac>'+extra)).correct,false);
  }
  assert.throws(() => checkCopy(fragment.replace('<msqrt>','<msqrt><mspace>42+</mspace>')));
  assert.throws(() => checkCopy(fragment.replace('<msqrt>','<msqrt><![CDATA[42+]]>')));
  assert.throws(() => checkCopy(full.replace('1998','1999')));
});

test('the failure denominator includes interrupted runs without inventing timings',() => {
  const failed = assess({route:'MathLive',errors:['Timeout'],events:[],marks:{},writes:[]});
  const result = summarize([failed]);
  assert.equal(failed.ok,false);
  assert.equal(result.attempts,1);
  assert.equal(result.failures,1);
  assert.equal(result.ms.first.median,null);
  assert.equal(result.counts.copy.keys.n,0);
});

test('Проверка второго переноса сохраняет вложенные ошибки в числовом токене',()=>{
  const edited=fragment.replace('<mn>3</mn>','<mn>4</mn>');
  assert.ok(checkCopy(edited,'4').correct);
  assert.equal(checkCopy(edited).correct,false);
  assert.equal(checkCopy(fragment,'4').correct,false);
  assert.throws(()=>checkCopy(edited.replace('<mn>4</mn>','<mn><merror>4</merror></mn>'),'4'));
  assert.throws(()=>checkCopy(edited,'<mi/>'));
});
