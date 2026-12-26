import test from 'node:test';
import assert from 'node:assert/strict';
import { convertFormula, parseFormula, serializeFormula } from '../../src/core/index.js';

const tex = String.raw;
const source = tex`\sum_{\substack{r=4\\r\ne h}}^p r^3+9`;

test('обе строки составляют нижний предел одной суммы', () => {
  const input = '  ' + source + '\n';
  const parsed = parseFormula(input);
  assert.equal(parsed.format, 'latex');
  assert.equal(parsed.source, input);
  assert.deepEqual(parsed.warnings, []);
  const [sum, plus, nine] = parsed.tree.children;
  assert.equal(sum.type, 'nary');
  assert.equal(sum.operator, '∑');
  assert.equal(sum.position, 'limits');
  assert.equal(sum.sub.type, 'matrix');
  assert.equal(sum.sub.layout, 'equations');
  assert.deepEqual(sum.sub.rows.map(line => line.length), [1, 1]);
  assert.deepEqual(sum.sub.rows.map(([entry]) => entry.children.map(n => n.value)), [
    ['r', '=', '4'], ['r', '≠', 'h'],
  ]);
  assert.equal(sum.sup.value, 'p');
  assert.equal(sum.body.base.value, 'r');
  assert.equal(sum.body.sup.value, '3');
  assert.deepEqual([plus.value, nine.value], ['+', '9']);
});

test('LaTeX и поле MathLive используют разные записи одного дерева', () => {
  const tree = parseFormula(source).tree;
  const latex = serializeFormula(tree, 'latex');
  const field = serializeFormula(tree, 'mathlive');
  assert.equal(latex.text, tex`\sum_{\substack{r=4\\r\neq h}}^{p}r^{3}+9`);
  assert.equal(field.text, tex`\sum_{\begin{gathered}r=4\\r\neq h\end{gathered}}^{p}r^{3}+9`);
  assert.match(field.warnings.join(' '), /расстояние между строками/);
  assert.deepEqual(parseFormula(source, 'mathlive').tree, tree);
  for (const format of ['latex', 'mathlive', 'ascii', 'unicodemath', 'omml']) {
    const result = convertFormula(source, 'latex', format);
    assert.equal(result.source, source);
    assert.deepEqual(parseFormula(result.text, format).tree, tree, format);
    assert.doesNotMatch(result.warnings.join(' '), /Неизвестная команда|структур/);
  }
});

test('OMML сохраняет ряд уравнений, MathML предупреждает о замене таблицей', () => {
  const office = convertFormula(source, 'latex', 'omml');
  const lower = office.text.match(/<m:sub><m:eqArr>(.*?)<\/m:eqArr><\/m:sub>/)?.[1];
  assert.ok(lower);
  assert.equal((lower.match(/<m:e>/g) ?? []).length, 2);
  assert.match(lower, /<m:t>4<\/m:t>.*<\/m:e><m:e>.*<m:t>≠<\/m:t>.*<m:t>h<\/m:t>/);
  assert.equal((office.text.match(/<m:nary>/g) ?? []).length, 1);
  assert.doesNotMatch(office.text, /substack|gathered|<m:m>/);
  const browser = convertFormula(office.text, 'omml', 'mathml');
  assert.match(browser.text, /<munderover>.*<mtable>.*<\/mtable><mi>p<\/mi><\/munderover>/);
  assert.equal((browser.text.match(/<mtr>/g) ?? []).length, 2);
  assert.match(browser.warnings.join(' '), /таблицей/);
  assert.match(browser.warnings.join(' '), /структура/);
  const expected = structuredClone(office.tree);
  expected.children[0].sub.layout = 'matrix';
  assert.deepEqual(parseFormula(browser.text).tree, expected);
});

test('переносы вложенных конструкций относятся к своим строкам', () => {
  const examples = [
    tex`\prod^{\substack{u>2\\v<8}}_{\substack{j=0\\j\ne q}}\sqrt{j}`,
    tex`\lim_{\substack{a\to0\\b\to1}}\frac{a}{b}`,
    tex`y_{\substack{\frac{a}{b}\\\sqrt{v+1}}}^5`,
    tex`\sum_{\substack{\sum_{\substack{q>2\\q<7}}^m a\\b}}^n c`,
    tex`\sum_{\substack{p\\\begin{matrix}z&x\\y&w\end{matrix}}}^n q`,
    tex`\sum_{\substack{\text{слева & справа}\\u\&v}}^n q`,
  ];
  for (const input of examples) {
    const { tree, warnings } = parseFormula(input, 'latex');
    assert.deepEqual(warnings, [], input);
    for (const format of ['latex', 'mathlive', 'omml']) {
      const result = serializeFormula(tree, format);
      assert.deepEqual(parseFormula(result.text, format).tree, tree, result.text);
    }
  }
  const nested = parseFormula(examples[4]).tree;
  assert.equal(nested.sub.rows.length, 2);
  assert.equal(nested.sub.rows[1][0].layout, 'matrix');
  assert.equal(nested.sub.rows[1][0].rows.length, 2);
});

test('имя команды в обычном тексте не создаёт строк и не запускает команды', () => {
  const plain = tex`\substack{буквы}`;
  const xml = '<math><mtext>' + plain + '</mtext></math>';
  for (const format of ['latex', 'mathlive']) {
    const out = convertFormula(xml, 'mathml', format);
    assert.doesNotMatch(out.text, /\\substack\b/);
    assert.deepEqual(parseFormula(out.text, format).tree, { type: 'text', value: plain });
  }
  assert.equal(parseFormula(tex`\text{\substack{буквы}}`).tree.type, 'text');
  assert.ok(parseFormula(tex`\substackextra{v}`).warnings.some(w => /Неизвестная/.test(w)));
});

test('пропуски строк не теряются и отмечаются по номеру', () => {
  for (const [body, missing] of [
    ['', 1], [tex`\\q`, 1], [tex`p\\`, 2], [tex`p\\\\v`, 2],
    [tex`p\\\text{ }`, 2], [tex`p\\{}`, 2], [tex`p\\\placeholder{}`, 2],
  ]) {
    const result = parseFormula('\\substack{' + body + '}', 'latex');
    assert.match(result.warnings.join(' '), new RegExp('строка ' + missing));
    const rendered = serializeFormula(result.tree, 'mathlive');
    assert.deepEqual(parseFormula(rendered.text, 'mathlive').tree, result.tree);
  }
  assert.deepEqual(parseFormula(tex`\begin{matrix}a&\\&b\end{matrix}`).warnings, []);
});

test('завершающий перенос gathered отличается от явно пустой строки', () => {
  const normal = tex`\begin{gathered}u\\v\end{gathered}`;
  for (const ending of [tex`\\`, '\\\\ \n ']) {
    const finalBreak = normal.replace('\\end', ending + '\\end');
    for (const wrap of [body => body, body => '\\prod_{' + body + '}^m j']) {
      const { tree, warnings } = parseFormula(wrap(finalBreak));
      assert.deepEqual(warnings, []);
      assert.deepEqual(tree, parseFormula(wrap(normal)).tree);
      assert.equal((tree.sub ?? tree).rows.length, 2);
      assert.deepEqual(parseFormula(serializeFormula(tree, 'omml').text).tree, tree);
    }
  }
  const blank = parseFormula(tex`\begin{gathered}u\\{}\\\end{gathered}`);
  assert.equal(blank.tree.rows.length, 2);
  assert.match(blank.warnings.join(' '), /строка 2/);
  const stack = parseFormula(tex`\sum_{\substack{v\\}}^m a`).tree;
  const field = serializeFormula(stack, 'mathlive');
  assert.ok(field.text.includes(tex`v\\{}\end{gathered}`));
  assert.deepEqual(parseFormula(field.text, 'mathlive').tree, stack);
});

test('группа в начале строки защищает звёздочку и квадратные скобки в обоих форматах', () => {
  const input = tex`\sum_{\substack{u\\{*a}\\{[v,w]}}}^m j`;
  const { tree } = parseFormula(input);
  for (const format of ['latex', 'mathlive']) {
    const result = serializeFormula(tree, format);
    assert.ok(result.text.includes(tex`u\\{*a}\\{\left[v,w\right]}`), result.text);
    assert.doesNotMatch(result.warnings.join(' '), /структура|не удалось повторно/i);
    assert.deepEqual(parseFormula(result.text, format).tree, tree);
  }
});

test('перенос после удаления в MathLive обозначает пустую строку, в исходном LaTeX он необязателен', () => {
  const rows = tex`\begin{gathered}u\\v\\ \end{gathered}`;
  for (const prefix of ['', 'a^', '\\sum_', '\\prod^']) {
    const input = prefix ? prefix + '{' + rows + '}z' : rows;
    const manual = parseFormula(input, 'latex');
    const field = parseFormula(input, 'mathlive');
    const lines = tree => {
      const base = tree.type === 'row' ? tree.children[0] : tree;
      return (base.sup ?? base.sub ?? base).rows;
    };
    assert.deepEqual(parseFormula(input).tree, manual.tree);
    assert.equal(lines(manual.tree).length, 2);
    assert.deepEqual(manual.warnings, []);
    assert.equal(lines(field.tree).length, 3);
    assert.deepEqual(lines(field.tree)[2], [{ type: 'row', children: [] }]);
    assert.match(field.warnings.join(' '), /строка 3/);
    for (const format of ['latex', 'mathlive', 'omml']) {
      const text = serializeFormula(field.tree, format).text;
      assert.deepEqual(parseFormula(text, format).tree, field.tree);
    }
  }
});

test('ошибки группировки и неоднозначные разделители не проходят как обычные строки', () => {
  for (const input of [
    tex`\substack`, tex`\substack a`, tex`\substack\{a\\b\}`, tex`\substack{a\\b`,
    tex`\substack{a&b\\c}`, tex`\substack{a\\[2pt]b}`, tex`\substack{a\\*b}`,
    tex`\substack{b_\\a}`, tex`\substack{\frac{a}\\p}`,
  ]) assert.throws(() => parseFormula(input, 'latex'), /групп|столбец|перенос|аргумент/i, input);
  assert.throws(() => parseFormula('\\substack{'.repeat(90) + 'j' + '}'.repeat(90)), /вложенных/);
  assert.throws(() => parseFormula('\\substack{' + Array(4097).fill('j').join('\\\\') + '}'), /ячеек/);
});
