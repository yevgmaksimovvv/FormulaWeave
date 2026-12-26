import test from 'node:test';
import assert from 'node:assert/strict';
import { convertFormula, parseFormula, serializeFormula } from '../../src/core/index.js';

const tex = String.raw;
const formats = ['latex', 'mathlive', 'mathml', 'omml', 'unicodemath', 'ascii'];
const parse = (input, format = 'latex') => parseFormula(input, format).tree;
const mod = { type: 'symbol', kind: 'operator', value: 'mod' };
const office = body => '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">' + body + '</m:oMath>';
const run = (chars, props = '') => '<m:r>' + (props ? '<m:rPr>' + props + '</m:rPr>' : '') + '<m:t>' + chars + '</m:t></m:r>';
const upright = '<m:sty m:val="p"/>';

function roundTrip(input) {
  const { tree, warnings } = parseFormula(input, 'latex');
  assert.deepEqual(warnings, [], input);
  for (const to of formats) {
    const result = convertFormula(input, 'latex', to);
    assert.equal(result.source, input);
    assert.deepEqual(parse(result.text, to), tree, `${input} → ${to} → ${result.text}`);
    assert.doesNotMatch(result.warnings.join(' '), /неизвестн|структур|повторно/i);
  }
  return tree;
}

test('знак градуса не подменяет окружность в показателе степени', () => {
  for (const input of ['°', tex`\degree`, 'v°w', tex`v\degree w`, '24.5°', 'T=-12°C', tex`\sqrt{9°+p}`]) {
    const tree = roundTrip(input);
    const latex = serializeFormula(tree, 'latex').text;
    assert.ok(latex.includes('°'));
    assert.doesNotMatch(latex, /\\degree|\\circ/);
    assert.ok(serializeFormula(tree, 'mathlive').text.includes('\\degree'));
  }
  assert.deepEqual(parse('55°', 'unicodemath'), parse(tex`55\degree`));
  assert.deepEqual(parse('55 degree', 'ascii'), parse(tex`55\degree`));
  assert.equal(parse(tex`55^\circ`).base.value, '55');
  assert.equal(parse(tex`55^\circ`).sup.value, '∘');
  assert.deepEqual(parse('55°').children.map(n => n.value), ['55', '°']);
});

test('прямая буква единицы отделена от знака градуса', () => {
  const tree = parse(tex`-21\degree\mathrm{C}`);
  assert.equal(tree.children[2].value, '°');
  assert.equal(tree.children[3].variant, 'normal');
  assert.equal(tree.children[3].body.value, 'C');
  for (const format of ['latex', 'mathlive', 'omml', 'mathml', 'ascii']) {
    assert.deepEqual(parse(serializeFormula(tree, format).text, format), tree);
  }
  const linear = serializeFormula(tree, 'unicodemath');
  assert.equal(linear.text, '−21°"C"');
  assert.match(linear.warnings.join(' '), /структура/);
});

test('двойной штрих над предыдущей буквой не захватывает соседнюю переменную', () => {
  const expected = parse(tex`v\dprime w`);
  for (const input of [tex`v\dprime w`, tex`v^{\doubleprime}w`, tex`v^{\prime\prime}w`, "v''w", 'v″w', 'v′′w']) {
    assert.deepEqual(roundTrip(input), expected);
  }
  const [first, next] = expected.children;
  assert.equal(first.base.value, 'v');
  assert.equal(first.sup.type, 'symbol');
  assert.equal(first.sup.value, '″');
  assert.equal(next.value, 'w');
  assert.equal(serializeFormula(expected, 'mathlive').text, tex`v^{\doubleprime}w`);
  assert.equal(serializeFormula(expected, 'latex').text, tex`v^{\dprime}w`);
  assert.equal(serializeFormula(expected, 'ascii').text, "v'' w");
  assert.equal(serializeFormula(expected, 'unicodemath').text, 'v″ w');
});

test('штрих у производной, нижнего индекса и многозначного числа', () => {
  for (const input of [tex`\dprime`, '″', "f''(t)", tex`g_k^{\prime\prime}(s)`, tex`\frac{g''(r)+17°}{q\bmod 3}`, '45″', "12.5''"]) {
    roundTrip(input);
  }
  const numeric = parse('45″');
  assert.equal(numeric.base.value, '45');
  assert.equal(numeric.sup.value, '″');
  assert.deepEqual(parse("45''", 'ascii'), numeric);
  const indexed = parse("f_i''(t)").children[0];
  assert.deepEqual([indexed.base.value, indexed.sub.value, indexed.sup.value], ['f', 'i', '″']);
  const derivative = parse("f''(t)");
  assert.match(serializeFormula(derivative, 'mathml').text, /<msup><mi>f<\/mi><mo>″<\/mo><\/msup>.*<mi>t<\/mi>/);
  assert.match(serializeFormula(derivative, 'omml').text, /<m:sSup>.*<m:t>f<\/m:t>.*<m:sup>.*<m:t>″<\/m:t>.*<\/m:sSup><m:d>/);
  assert.throws(() => parse("f^2''"), /штрих/);
});

test('отдельный штрих из XML не создаёт показатель у соседней буквы', () => {
  for (const xml of [office(run('r') + run('″') + run('s')), '<math><mi>r</mi><mo>″</mo><mi>s</mi></math>']) {
    const tree = parseFormula(xml).tree;
    assert.deepEqual(tree.children.map(item => item.value), ['r', '″', 's']);
    for (const format of formats) assert.deepEqual(parse(serializeFormula(tree, format).text, format), tree);
  }
});

test('бинарный mod остаётся одним оператором между двумя операндами', () => {
  for (const input of [tex`v\bmod n=z`, tex`29\bmod 6=5`, tex`(u+v)\bmod (n+1)=r`,
    tex`\frac{b\bmod k}{k^2}`, tex`x\bmod -5`, tex`\sqrt{p\bmod n}`]) roundTrip(input);
  const tree = parse(tex`p\bmod q=r`);
  assert.deepEqual(tree.children[1], mod);
  assert.deepEqual(tree.children.map(n => n.value), ['p', 'mod', 'q', '=', 'r']);
  for (const format of ['ascii', 'unicodemath']) {
    assert.deepEqual(parse('p mod q=r', format), tree);
    assert.equal(serializeFormula(tree, format).text, 'p mod q=r');
  }
  for (const format of ['latex', 'mathlive']) assert.equal(serializeFormula(tree, format).text, tex`p\bmod q=r`);
  const markup = serializeFormula(tree, 'mathml').text;
  assert.match(markup, /<mi>p<\/mi><mo>mod<\/mo><mi>q<\/mi>/);
  const xml = serializeFormula(tree, 'omml');
  assert.match(xml.text, /<m:r><m:rPr><m:sty m:val="p"\/><\/m:rPr><m:t>mod<\/m:t><\/m:r>/);
  assert.doesNotMatch(xml.text, /<m:nor|<m:func/);
  assert.match(xml.warnings.join(' '), /mod/);
});

test('неоднозначный mod в OMML требует контекста и сообщения', () => {
  const between = part => parseFormula(office(run('v') + part + run('s')));
  const binary = between(run('mod', upright));
  assert.deepEqual(binary.tree.children[1], mod);
  assert.match(binary.warnings.join(' '), /проверьте/i);
  const plain = between(run('mod'));
  assert.equal(plain.tree.children[1].kind, 'identifier');
  assert.match(plain.warnings.join(' '), /неоднозначна/);
  assert.doesNotMatch(serializeFormula(plain.tree, 'latex').text, /\\bmod/);
  assert.equal(between(run('mod', '<m:nor/>')).tree.children[1].type, 'text');
  assert.equal(between(run('mod', upright + '<m:lit/>')).tree.children[1].type, 'style');
  assert.equal(parseFormula(office(run('mod', upright))).tree.type, 'style');
  assert.equal(between(run('m', upright) + run('o', upright) + run('d', upright)).tree.children.length, 5);
  const style = serializeFormula(parse(tex`r\mathrm{mod}s`), 'omml');
  assert.equal(parse(style.text, 'omml').children.length, 5);
  assert.doesNotMatch(serializeFormula(parse(style.text, 'omml'), 'latex').text, /\\bmod/);
});

test('имена функций, текст и переменные не становятся бинарным оператором', () => {
  assert.equal(parse(tex`\mod{p}`).type, 'function');
  assert.equal(parse(tex`\operatorname{mod}(a,b)`).type, 'function');
  assert.equal(parse('mod(x)', 'ascii').type, 'function');
  assert.equal(parse('a mod b').children.length, 5);
  for (const input of ['model', 'dprimeX', 'doubleprimeX', 'bmodulus', 'degrees']) {
    for (const format of ['latex', 'ascii', 'unicodemath']) {
      const fields = parse(input, format).children;
      assert.ok(fields.every(item => item.kind === 'identifier'));
      assert.equal(fields.map(item => item.value).join(''), input);
    }
  }
  const literal = tex`\text{mod ° ″ degree dprime}`;
  assert.deepEqual(parse(literal), { type: 'text', value: 'mod ° ″ degree dprime' });
  assert.equal(parse(tex`r\text{mod}s`).children[1].type, 'text');
  for (const unknown of [tex`\bmodu`, tex`\degreeX`, tex`\dprimeX`, tex`\doubleprimeX`]) {
    const output = convertFormula(unknown, 'latex', 'mathml');
    assert.match(output.warnings.join(' '), /Неизвестная команда/);
    assert.equal(output.source, unknown);
    assert.equal(output.tree.value, unknown);
  }
});
