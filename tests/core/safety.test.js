import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFormula, serializeFormula, convertFormula } from '../../src/core/index.js';

const hasRussianMessage = error => error instanceof Error && /[А-Яа-яЁё]/.test(error.message)
  && !(error instanceof TypeError || error instanceof RangeError);

test('некорректный XML и неверные аргументы структур не принимаются', () => {
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
  const cases = [
    '<math><mi>p</math>', '<math/><math/>', '<math><mi>t & u</mi></math>',
    '<math><mi>&#x110000;</mi></math>', '<math><mi>&#0;</mi></math>', '<math><mi>&#xD800;</mi></math>',
    '<math><mi>&unknown;</mi></math>', '<math><mi foo=z>j</mi></math>', '<m:math><mi>t</mi></m:math>',
    '<math><mi x="a" x="b">p</mi></math>', '<math xmlns="urn:wrong"><mi>w</mi></math>',
    '<math><mi xmlns="urn:wrong">w</mi></math>', '<math><mi><mn>9</mn></mi></math>',
    '<math><mfrac><mi>p</mi></mfrac></math>', '<math><mroot/></math>', '<math><msub/></math>',
    '<math><mrow>текст вне токена</mrow></math>', '<math><mfrac><mi>r</mi><mn>3</mn><mi>q</mi></mfrac></math>',
    '<math><mtable><mtr/></mtable></math>', '<math><mtable><mi>n</mi></mtable></math>',
    '<math><mmultiscripts><mi>a</mi><mi>b</mi></mmultiscripts></math>',
    '<oMath><r><t>z</t></r></oMath>', '<oMath xmlns="urn:other"/>',
    `<oMath xmlns="${office}"><f><num/></f></oMath>`,
    `<oMath xmlns="${office}"><f><num/><den/><den/></f></oMath>`,
    `<oMath xmlns="${office}"><rad><deg/></rad></oMath>`,
  ];
  for (const xml of cases) assert.throws(() => parseFormula(xml), hasRussianMessage, xml);
});

test('DTD, сущности и инструкции обработки отвергаются до разбора', () => {
  const sources = [
    '<!DOCTYPE math><math/>',
    '<!DOCTYPE math [<!ENTITY x "x">]><math><mi>&x;</mi></math>',
    '<!DOCTYPE math SYSTEM "urn:forbidden"><math/>',
    '<?example data?><math/>',
  ];
  for (const xml of sources) assert.throws(() => parseFormula(xml), /запрещены/);
});

test('рендер строит MathML заново и экранирует текст', () => {
  const xml = '<math style="display:none" onclick="x()"><mrow href="data:text/html,test">'
    + '<mi mathvariant="normal" mathcolor="url(test)" onload="bad()">q</mi>'
    + '<mtext><![CDATA[</mtext><img src=x>]]></mtext><script>unexpected</script></mrow></math>';
  const result = convertFormula(xml, 'mathml', 'mathml');
  assert.equal(result.source, xml);
  assert.ok(result.warnings.length >= 4);
  assert.doesNotMatch(result.text, /<img|<script|onload|onclick|href=|style=|url\(/i);
  assert.match(result.text, /&lt;\/mtext&gt;&lt;img src=x&gt;/);
  assert.match(result.text, /<mtext>unexpected<\/mtext>/);
  assert.match(result.text, /<mi mathvariant="normal">q<\/mi>/);
  assert.deepEqual(parseFormula(result.text).tree, result.tree);
});

test('пользовательское дерево не управляет именами тегов и стилями', () => {
  const body = { type: 'text', value: '"<&\'>😀' };
  const outside = [
    { type: 'script src=x', body },
    { type: 'symbol', kind: 'constructor', value: 'r' },
    { type: 'style', color: '#123456" href="x', body },
    { type: 'style', variant: 'normal" onclick="x', body },
    { type: 'enclosure', notation: 'box" href="x', body },
    { type: 'row', children: [null] },
  ];
  for (const item of outside) {
    for (const target of ['mathml', 'omml', 'latex']) {
      assert.throws(() => serializeFormula(item, target), hasRussianMessage);
    }
  }
  for (const format of ['omml', 'mathml']) {
    const { text } = serializeFormula(body, format);
    assert.match(text, /&quot;&lt;&amp;&apos;&gt;😀/);
    assert.deepEqual(parseFormula(text, format).tree, body);
  }
});

test('ограничения длины, глубины, размера матрицы и повторных ссылок', () => {
  const tooManyTags = '<math>' + '<mi/>'.repeat(20001) + '</math>';
  const tooDeep = '<math>' + '<mrow>'.repeat(129) + '<mn>2</mn>' + '</mrow>'.repeat(129) + '</math>';
  for (const value of [
    'x'.repeat(131073), 'p'.repeat(10001), '√'.repeat(100) + 't',
    '('.repeat(300) + 'q' + ')'.repeat(300), '■(' + '&'.repeat(4096) + ')',
    tooManyTags, tooDeep, '<math>' + '<!--'.repeat(30000), '\0', 'a\uD800',
  ]) assert.throws(() => parseFormula(value), hasRussianMessage);
  const cyclic = { type: 'root', degree: null };
  cyclic.body = cyclic;
  assert.throws(() => serializeFormula(cyclic, 'omml'), /вложенных/);
  const repeated = { type: 'text', value: 'u'.repeat(3000) };
  assert.throws(() => serializeFormula({ type: 'row', children: Array(50).fill(repeated) }, 'mathml'), /текста/);
});

test('ошибки формата и незаконченная линейная запись дают сообщения на русском', () => {
  for (const source of [null, 9, '', '  ', 'u/', '/k', 'z^', '(n]', '((x)', 'v_1_2',
    'x+/y', '$f', '\\frac{8}', '\\sqrt[3', '\\begin{matrix}p\\end{cases}', '■(1&2', '√(z']) {
    assert.throws(() => parseFormula(source), hasRussianMessage, String(source));
  }
  assert.throws(() => parseFormula('z', 'javascript'), /формат/);
  assert.throws(() => convertFormula('z', 'auto', 'auto'), /формат/);
  assert.throws(() => convertFormula('z', 'auto', 'constructor'), /формат/);
});

test('число разных предупреждений ограничено', () => {
  const source = Array.from({ length: 60 }, (_, i) => '\\unknown' + 'a'.repeat(i + 1)).join(' ');
  const result = parseFormula(source, 'latex');
  assert.ok(result.warnings.length <= 31);
  assert.match(result.warnings.at(-1), /скрыты/);
  assert.equal(result.source, source);
});
