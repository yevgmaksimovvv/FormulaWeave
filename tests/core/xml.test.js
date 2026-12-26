import test from 'node:test';
import assert from 'node:assert/strict';
import { convertFormula, parseFormula, serializeFormula } from '../../src/core/index.js';

const office = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const strict = 'http://purl.oclc.org/ooxml/officeDocument/math';
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const wrap = (body, namespace = office) => `<m:oMath xmlns:m="${namespace}" xmlns:w="${word}">${body}</m:oMath>`;
const run = value => `<m:r><m:t>${value}</m:t></m:r>`;
const arg = value => `<m:e>${run(value)}</m:e>`;
const tree = xml => parseFormula(xml).tree;

test('положение черты при чтении OMML совпадает с Word и явно записывается при экспорте', () => {
  const bar = pr => wrap('<m:bar>' + pr + arg('z') + '</m:bar>');
  for (const pr of ['', '<m:barPr/>', '<m:barPr><m:pos/></m:barPr>',
    '<m:barPr><m:pos m:val=""/></m:barPr>', '<m:barPr><m:pos m:val="bad"/></m:barPr>']) {
    const read = convertFormula(bar(pr), 'omml', 'latex');
    assert.equal(read.text, '\\underline{z}');
    assert.match(read.warnings.join(' '), /черты OMML.*снизу/);
    assert.match(serializeFormula(read.tree, 'omml').text, /<m:pos m:val="bot"/);
  }
  for (const [pos, latex] of [['bot', '\\underline{z}'], ['top', '\\overline{z}']]) {
    const result = convertFormula(bar('<m:barPr><m:pos m:val="' + pos + '"/></m:barPr>'), 'omml', 'latex');
    assert.equal(result.text, latex);
    assert.deepEqual(result.warnings, []);
  }
});

test('пространства имён OMML не зависят от префикса', () => {
  const expr = '<m:f><m:num>' + run('p+8') + '</m:num><m:den>' + run('q-3') + '</m:den></m:f>';
  const expected = tree(wrap(expr));
  const otherPrefix = wrap(expr, strict).replaceAll('m:', 'eq:').replace('xmlns:m=', 'xmlns:eq=');
  assert.deepEqual(tree(otherPrefix), expected);
  assert.deepEqual(tree(wrap(expr, strict).replaceAll('m:', '').replace('xmlns:m=', 'xmlns=')), expected);
  assert.equal(serializeFormula(expected, 'latex').text, '\\frac{p+8}{q-3}');
  assert.match(serializeFormula(expected, 'omml').text, /^<m:oMath xmlns:m="http:\/\/schemas\.openxmlformats\.org\//);
});

test('корень без аргумента deg, с пустым deg и с явным показателем', () => {
  const expression = degree => wrap('<m:rad><m:radPr><m:degHide m:val="1"/><m:ctrlPr><w:rPr/></m:ctrlPr></m:radPr>'
    + degree + '<m:e><m:r><w:rPr/><m:t xml:space="preserve">h+4</m:t></m:r></m:e></m:rad>');
  const noElement = parseFormula(expression(''));
  assert.equal(noElement.tree.degree, null);
  assert.deepEqual(noElement.warnings, []);
  assert.deepEqual(noElement.tree, tree(expression('<m:deg/>')));
  const visible = tree(wrap('<m:rad><m:deg>' + run('7') + '</m:deg>' + arg('p') + '</m:rad>'));
  assert.equal(visible.degree.value, '7');
  assert.match(parseFormula(expression('<m:deg>' + run('7') + '</m:deg>')).warnings[0], /скрытый/);
});

test('только отсутствие chr означает интеграл, пустое значение сохраняется', () => {
  const input = property => wrap('<m:nary><m:naryPr>' + property + '<m:supHide m:val="1"/></m:naryPr>'
    + '<m:sub>' + run('2') + '</m:sub><m:sup/>' + arg('v') + '</m:nary>');
  const implicit = tree(input(''));
  assert.equal(implicit.operator, '∫');
  assert.equal(implicit.position, 'side');
  assert.equal(implicit.sub.value, '2');
  assert.equal(implicit.sup, null);
  const blank = tree(input('<m:chr m:val=""/>'));
  assert.equal(blank.operator, '');
  assert.equal(tree(input('<m:chr/>')).operator, '');
  for (const format of ['omml', 'mathml']) {
    const result = serializeFormula(blank, format).text;
    assert.ok(!result.includes('∫'));
    assert.deepEqual(tree(result), blank);
  }
  assert.ok(serializeFormula(blank, 'latex').warnings.length > 0);
});

test('функция и предел не меняют начертание аргумента', () => {
  const initial = parseFormula('\\lim_{t\\to 9}\\cos t').tree;
  const xml = serializeFormula(initial, 'omml').text;
  assert.match(xml, /<m:func><m:fName><m:limLow>/);
  assert.match(xml, /<m:lim><m:r><m:t>t<\/m:t>/);
  assert.deepEqual(tree(xml), initial);
});

test('несколько аргументов скобки становятся видимым разделителем множества', () => {
  const xml = wrap('<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val="}"/><m:sepChr m:val="|"/></m:dPr>'
    + arg('j') + arg('j≤9') + '</m:d>');
  const original = parseFormula(xml);
  assert.deepEqual(original.warnings, []);
  const reconstructed = serializeFormula(original.tree, 'omml').text;
  assert.equal((reconstructed.match(/<m:e>/g) ?? []).length, 2);
  assert.match(reconstructed, /<\/m:e><m:e>/);
  assert.equal(original.tree.body.children[1].value, '∣');
  for (const format of ['latex', 'ascii', 'unicodemath', 'omml', 'mathml']) {
    const output = serializeFormula(original.tree, format).text;
    assert.deepEqual(parseFormula(output, format).tree, original.tree, format);
  }
});

test('разные начертания, цвет, текст с пробелами и границы символов', () => {
  const raw = wrap('<m:r><m:rPr><m:sty m:val="bi"/></m:rPr><w:rPr><w:color w:val="38A1CE"/></w:rPr><m:t>W</m:t></m:r>'
    + '<m:r><m:rPr><m:nor/></m:rPr><m:t xml:space="preserve"> отсчётов </m:t></m:r>');
  const original = parseFormula(raw);
  assert.deepEqual(original.warnings, []);
  assert.equal(original.tree.children[0].variant, 'bold-italic');
  assert.equal(original.tree.children[0].color, '#38A1CE');
  assert.equal(original.tree.children[1].value, ' отсчётов ');
  const mathml = serializeFormula(original.tree, 'mathml').text;
  assert.match(mathml, /mathvariant="bold-italic" mathcolor="#38A1CE">𝑾/);
  assert.deepEqual(tree(mathml), original.tree);
  assert.deepEqual(tree(serializeFormula(original.tree, 'omml').text), original.tree);
});

test('перенос строгой OMML с цветом и индексом в обычную OMML', () => {
  const xml = wrap('<m:sSub><m:e><m:r><w:rPr><w:color w:val="908070"/></w:rPr><m:t>δ</m:t></m:r></m:e>'
    + '<m:sub>' + run('n') + '</m:sub></m:sSub>', strict)
    .replace(word, 'http://purl.oclc.org/ooxml/wordprocessingml/main');
  const output = convertFormula(xml, 'auto', 'omml');
  assert.match(output.text, /w:color w:val="908070"/);
  assert.equal(output.tree.base.color, '#908070');
  assert.deepEqual(tree(output.text), output.tree);
});

test('абзац с двумя формулами содержит два выражения', () => {
  const input = `<m:oMathPara xmlns:m="${office}">${wrap(run('p'))}${wrap(run('q'))}</m:oMathPara>`;
  const result = parseFormula(input);
  assert.equal(result.tree.layout, 'equations');
  assert.deepEqual(result.tree.rows.map(line => line[0].value), ['p', 'q']);
  assert.ok(result.warnings.length);
});

test('MathML с пространством имён, числовыми ссылками и невидимым применением функции', () => {
  const xml = '<?xml version="1.0"?><m:math xmlns:m="http://www.w3.org/1998/Math/MathML">'
    + '<m:mi>sin</m:mi><m:mo>&#x2061;</m:mo><m:mroot><m:mi>&#950;</m:mi><m:mn>5</m:mn></m:mroot></m:math>';
  const result = convertFormula(xml, 'auto', 'latex');
  assert.equal(result.format, 'mathml');
  assert.equal(result.tree.type, 'function');
  assert.equal(result.tree.body.degree.value, '5');
  assert.equal(result.tree.body.body.value, 'ζ');
  assert.equal(result.text, '\\sin\\sqrt[5]{\\zeta}');
});

test('MathML с пустыми ячейками, разделителями и подписью под символом', () => {
  const table = tree('<math><mtable><mtr><mtd/><mtd><mi>w</mi></mtd></mtr></mtable></math>');
  assert.equal(table.rows.length, 1);
  assert.deepEqual(table.rows[0][0], { type: 'row', children: [] });
  assert.equal(table.rows[0][1].value, 'w');
  const fence = tree('<math><mfenced open="[" close=")" separators=";"><mn>5</mn><mn>8</mn></mfenced></math>');
  assert.equal(fence.left, '[');
  assert.equal(fence.right, ')');
  assert.equal(fence.body.children[1].value, ';');
  const under = tree('<math><munder><mo>≡</mo><mi>j</mi></munder></math>');
  assert.equal(under.position, 'limits');
  assert.equal(under.sub.value, 'j');
});

test('тело semantics имеет приоритет над аннотациями', () => {
  const xml = '<math><semantics><mi>u</mi><annotation encoding="application/x-tex">v</annotation>'
    + '<annotation-xml><span xmlns="http://www.w3.org/1999/xhtml">w</span></annotation-xml></semantics></math>';
  const output = convertFormula(xml, 'auto', 'mathml');
  assert.match(output.warnings[0], /аннотации/);
  assert.equal(output.tree.value, 'u');
  assert.doesNotMatch(output.text, /annotation|span/);
});
