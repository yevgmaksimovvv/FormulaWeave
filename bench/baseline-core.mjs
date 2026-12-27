import assert from 'node:assert/strict';
import { convertFormula, parseFormula } from '../src/core/index.js';
import { previewFile } from '../src/files/model.js';
import { examples, implicit, office, stacked } from './cases.mjs';
import { checkLatex, checkOffice, word } from './check.mjs';

// Fixed canonical spellings and trees, independent of the current writers.
const id = value => ({ type:'symbol', kind:'identifier', value });
const op = value => ({ type:'symbol', kind:'operator', value });
const row = (...children) => ({ type:'row', children });
const math = body => '<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">' + body + '</math>';
const omml = body => '<m:oMath xmlns:m="' + office + '" xmlns:w="' + word + '">' + body + '</m:oMath>';
const run = v => '<m:r><m:t>' + v + '</m:t></m:r>';
const matrix = (rows, layout = 'matrix') => ({ type:'matrix', rows, layout });
const canonical = [
  {
    tree:{ type:'fraction', numerator:id('a'), denominator:id('b'), bar:'bar' },
    latex:'\\frac{a}{b}', ascii:'a/b', unicodemath:'a/b',
    mathml:math('<mfrac><mi>a</mi><mi>b</mi></mfrac>'),
    omml:omml('<m:f><m:num>' + run('a') + '</m:num><m:den>' + run('b') + '</m:den></m:f>'),
  },
  {
    tree:row({ type:'style', body:id('v'), variant:'bold', color:null }, op('+'), id('v')),
    latex:'\\mathbf{v}+v', ascii:'mathbf(v)+v', unicodemath:'𝐯+v',
    mathml:math('<mrow><mi mathvariant="bold">𝐯</mi><mo>+</mo><mi>v</mi></mrow>'),
    omml:omml('<m:r><m:rPr><m:sty m:val="b"/></m:rPr><m:t>v</m:t></m:r>' + run('+') + run('v')),
  },
  {
    tree:matrix([[id('p'), row()], [id('q'), id('r')]]),
    latex:'\\begin{matrix}p&\\\\q&r\\end{matrix}', ascii:'matrix(p,;q,r)', unicodemath:'■(p&@q&r)',
    mathml:math('<mtable><mtr><mtd><mi>p</mi></mtd><mtd><mrow></mrow></mtd></mtr>' +
      '<mtr><mtd><mi>q</mi></mtd><mtd><mi>r</mi></mtd></mtr></mtable>'),
    omml:omml('<m:m><m:mr><m:e>' + run('p') + '</m:e><m:e></m:e></m:mr><m:mr><m:e>' +
      run('q') + '</m:e><m:e>' + run('r') + '</m:e></m:mr></m:m>'),
  },
];
const formats = ['latex','ascii','unicodemath','mathml','omml'];
const changed = 'При повторном разборе изменилась структура записи. Сверьте результат с исходником.';
const table = 'Строки выравнивания представлены таблицей MathML.';
const parens = 'В LaTeX обычные скобки из текстового фрагмента могут стать группой.';

export function checkConversions() {
  let pairs = 0;
  for (const sample of canonical) for (const from of formats) for (const to of formats) {
    const result = convertFormula(sample[from], from, to);
    assert.deepEqual(result.tree, sample.tree);
    assert.equal(result.text, sample[to]);
    assert.deepEqual(result.warnings, []);
    const reread = parseFormula(result.text, to);
    assert.deepEqual(reread.tree, sample.tree);
    assert.deepEqual(reread.warnings, []);
    pairs++;
  }

  // Keep the original #11 criteria and denominators separate.
  for (const sample of examples) {
    const forward = convertFormula(sample.latex, 'latex', 'omml');
    assert.equal(checkOffice(sample, forward.text), 'preserved');
    assert.deepEqual(forward.warnings, []);
  }
  for (const sample of [...examples, implicit]) {
    const reverse = convertFormula(sample.omml, 'omml', 'latex');
    assert.equal(checkLatex(sample, reverse.text), 'preserved');
    assert.deepEqual(reverse.warnings, sample === implicit ? [parens, changed] : []);
  }

  const rows = [[row(id('i'), op('='), { type:'symbol', kind:'number', value:'1' })],
    [row(id('i'), op('≠'), id('k'))]];
  const sum = { type:'nary', operator:'∑', sub:matrix(rows, 'equations'), sup:id('n'), body:id('i'), position:'limits' };
  const notices = {};
  for (const to of formats) {
    const result = convertFormula(stacked.latex, 'latex', to);
    assert.deepEqual(result.tree, sum);
    assert.deepEqual(result.warnings, to === 'mathml' ? [table, changed] : []);
    const reread = parseFormula(result.text, to);
    assert.deepEqual(reread.tree, to === 'mathml' ? { ...sum, sub:matrix(rows) } : sum);
    assert.deepEqual(reread.warnings, []);
    notices[to] = result.warnings;
  }

  const xmlError = 'Некорректный XML. Проверьте разметку, пространства имён и ссылки на символы.';
  const refused = {};
  for (const [format, input, message] of [
    ['latex','\\frac{a','Не закрыта скобка «{». Позиция 8.'],
    ['ascii','a/(','Не закрыта скобка «(». Позиция 4.'],
    ['unicodemath','√(','Ожидался знак «)». Позиция 3.'],
    ['mathml','<math>',xmlError], ['omml','<m:oMath>',xmlError],
  ]) {
    assert.throws(() => parseFormula(input, format), { message });
    refused[format] = message;
  }
  return { pairs, forward:examples.length, reverse:examples.length + 1,
    warnings:{ implicit:[parens, changed], stacked:notices }, refused };
}

const before = '\\documentclass{article}\r\n\\usepackage{amsmath}\r\n\\begin{document}\r\n' +
  '% Δ 𝛼\r\n\\begin{equation}\\label{eq:first}\\frac{a}{T}\\end{equation}\r\n' +
  '\\begin{equation}\\label{eq:second}';
const after = '\\end{equation}\r\n\\eqref{eq:second}, \\ref{eq:first}.\r\n\\end{document}\r\n';
const source = before + '\\frac{a}{T}' + after;
export function checkTexCopy(text) {
  assert.equal(text, before + '\\frac{a}{\\tau}' + after);
}

export function editTexFragment() {
  const message = 'Выберите одну формулу без ссылок, изображений и исполняемых команд.';
  for (const text of [source, '\\frac{a}{T}\\label{eq:first}']) {
    assert.throws(() => previewFile({ text, extension:'.tex' }), { message });
  }
  // Only the harness knows this span. 0.1.0 does not edit TeX documents.
  const text = source.slice(before.length, -after.length);
  const formula = previewFile({ text, extension:'.tex' });
  assert.deepEqual(formula.warnings, []);
  assert.equal(formula.tree.denominator.value, 'T');
  const replacement = convertFormula('a/τ', 'unicodemath', 'latex');
  assert.deepEqual(replacement.warnings, []);
  const copy = source.slice(0, before.length) + replacement.text + source.slice(-after.length);
  return { copy, refused:message };
}

export function checkTex() {
  const { copy, refused } = editTexFragment();
  checkTexCopy(copy);
  return { refused, harnessEdit:true };
}
