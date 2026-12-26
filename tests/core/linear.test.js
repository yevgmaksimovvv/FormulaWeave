import test from 'node:test';
import assert from 'node:assert/strict';
import { convertFormula, parseFormula, serializeFormula } from '../../src/core/index.js';

const tex = String.raw;
const tree = (input, format) => parseFormula(input, format).tree;
const convert = (input, target, from = 'auto') => convertFormula(input, from, target).text;

test('автоматический выбор формата и сохранение исходной строки', () => {
  const cases = [
    ['  $ p_i $  ', 'latex'], [tex`\[ q_{j+3} \]`, 'latex'],
    ['sqrt(z-8)', 'ascii'], ['θ₃≤√(ρ)', 'unicodemath'], ['<math><mi>p</mi></math>', 'mathml'],
  ];
  for (const [source, format] of cases) {
    const result = convertFormula(source, 'auto', 'omml');
    assert.equal(result.source, source);
    assert.equal(result.format, format);
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(result.tree, JSON.parse(JSON.stringify(result.tree)));
    assert.equal(parseFormula(result.text).format, 'omml');
  }
});

test('числитель с корнем и составной знаменатель остаются отдельными аргументами', () => {
  const source = 'sqrt(r+9)/(s-6)';
  const result = tree(source);
  assert.equal(result.type, 'fraction');
  assert.equal(result.numerator.type, 'root');
  assert.equal(result.numerator.degree, null);
  assert.deepEqual(result.numerator.body.children.map(n => n.value), ['r', '+', '9']);
  assert.deepEqual(result.denominator.children.map(n => n.value), ['s', '−', '6']);
  assert.equal(convert(source, 'latex'), tex`\frac{\sqrt{r+9}}{s-6}`);
  assert.equal(convert(source, 'unicodemath'), '√(r+9)/(s−6)');
});

test('скобки для границ дроби и скобки в самой формуле различаются', () => {
  assert.equal(convert('9/(c+d)', 'latex'), tex`\frac{9}{c+d}`);
  assert.equal(convert('9/((c+d))', 'latex'), tex`\frac{9}{\left(c+d\right)}`);
  assert.equal(convert('9/(c+d)^2', 'latex'), tex`\frac{9}{\left(c+d\right)^{2}}`);
  assert.equal(convert('9/(3+4/(5+p))', 'latex'), tex`\frac{9}{3+\frac{4}{5+p}}`);
  assert.equal(convert('a + uv/4z = b', 'latex'), tex`a+\frac{uv}{4z}=b`);
  assert.equal(tree('p/q', 'latex').children[1].value, '/');
  assert.equal(tree('p/q', 'ascii').type, 'fraction');
});

test('скобки меняют основание степени', () => {
  const negative = tree('-v^5'), grouped = tree('(-v)^5');
  assert.equal(negative.children[0].value, '−');
  assert.equal(negative.children[1].base.value, 'v');
  assert.equal(grouped.base.type, 'fence');
  assert.deepEqual(grouped.base.body.children.map(c => c.value), ['−', 'v']);
});

test('вложенные корни с показателем и без него', () => {
  const source = tex`\sqrt[5]{\sqrt{2+\frac{u}{v}}}`;
  const result = tree(source);
  assert.equal(result.degree.value, '5');
  assert.equal(result.body.type, 'root');
  assert.equal(result.body.body.children[2].type, 'fraction');
  assert.deepEqual(tree('root(5,sqrt(2+u/v))'), result);
  assert.deepEqual(tree('√(5&√(2+u/v))'), result);
});

test('составные индексы, верхние и нижние символы Unicode', () => {
  assert.deepEqual(tree('u₂³'), tree('u_2^3'));
  assert.deepEqual(tree('qᵢⁿ'), tree('q_i^n'));
  assert.equal(convert('p_(m_(r+2))^(n-8)', 'latex'), 'p_{m_{r+2}}^{n-8}');
  assert.equal(convert('w^3_4', 'latex'), 'w_{4}^{3}');
  assert.equal(tree(tex`{}_{8}^{17}\mathrm{O}`).position, 'pre');
});

test('основание логарифма отделено от символа применения функции', () => {
  const result = tree('log_7⁡u');
  assert.equal(result.type, 'function');
  assert.equal(result.name.sub.kind, 'number');
  assert.equal(result.name.sub.value, '7');
  assert.equal(result.body.value, 'u');
  assert.deepEqual(result, tree(tex`\log_{7}{u}`));
  assert.equal(tree('f⁡(r+1)').type, 'function');
});

test('границы аргумента суммы и предела сохраняют степень и дробь', () => {
  const sum = tex`\sum_{j=2}^{m}\left(j+5\right)^{3}`;
  const input = convert(sum, 'unicodemath');
  assert.deepEqual(tree(input), tree(sum));
  assert.equal(tree(input).body.type, 'script');
  assert.equal(tree('sum_(i=1)^n 1/i').body.type, 'fraction');
  assert.equal(tree('lim_(v->0) sin(v)/v').body.type, 'fraction');
  assert.equal(tree('p₂₅').sub.value, '25');
  assert.deepEqual(tree('6.25q/7'), tree(tex`\frac{6.25q}{7}`));
});

test('неизвестные команды не исполняются и остаются в исходнике', () => {
  const source = tex`\syscustom{p}+\notdefined{b}`;
  const result = convertFormula(source, 'latex', 'mathml');
  assert.equal(result.source, source);
  assert.equal(result.warnings.length, 2);
  assert.match(result.warnings[0], /Неизвестная команда/);
  assert.match(result.text, /<mtext>\\syscustom<\/mtext>/);
  assert.match(parseFormula(tex`\placeholder[slot]{}`, 'mathlive').warnings[0], /незаполненное/);
});

test('греческие буквы, имена множества и переменные не сливаются', () => {
  const source = tex`\theta\in\mathbb{Q}`;
  const expected = tree(source);
  assert.equal(convert(source, 'ascii'), 'theta in mathbb(Q)');
  assert.deepEqual(tree(convert(source, 'ascii'), 'ascii'), expected);
  assert.equal(convert(source, 'unicodemath'), 'θ∈ℚ');
  assert.deepEqual(tree('θ∈ℚ'), expected);
});

test('цвет различается в стандартном LaTeX и MathLive', () => {
  const editor = tex`\textcolor{#276AB3}{j}`;
  const compiler = tex`\textcolor[HTML]{276AB3}{j}`;
  const initial = tree(editor, 'mathlive');
  assert.equal(initial.color, '#276AB3');
  assert.deepEqual(tree(compiler, 'latex'), initial);
  assert.equal(serializeFormula(initial, 'latex').text, compiler);
  assert.equal(serializeFormula(initial, 'mathlive').text, editor);
  assert.deepEqual(tree(serializeFormula(initial, 'omml').text), initial);
  assert.deepEqual(tree(serializeFormula(initial, 'mathml').text), initial);
  assert.match(serializeFormula(initial, 'unicodemath').warnings[0], /цвет/);
});

test('кавычки в тексте и две соседние вставки различаются', () => {
  const source = tex`\text{фаза "А"}\text{, с}`;
  const encoded = convert(source, 'unicodemath');
  assert.equal(encoded, '"фаза ""А""" ", с"');
  assert.deepEqual(tree(encoded, 'unicodemath'), tree(source));
  assert.equal(tree(tex`\text{доля \% \& \{}`).value, 'доля % & {');
});

test('пустые ячейки в начале, середине и конце строки не исчезают', () => {
  const result = tree('■(&p&@u&&v@&&)');
  assert.deepEqual(result.rows.map(line => line.map(x => x.value ?? '')), [
    ['', 'p', ''], ['u', '', 'v'], ['', '', ''],
  ]);
  assert.deepEqual(result.rows[2][1], { type: 'row', children: [] });
  assert.deepEqual(tree('matrix(,p,;u,,v;,,)'), result);
  assert.deepEqual(tree('[[,p,],[u,,v],[,,]]').body, result);
  assert.ok(parseFormula('■(m&n@k)').warnings.some(message => message.includes('число ячеек')));
});
