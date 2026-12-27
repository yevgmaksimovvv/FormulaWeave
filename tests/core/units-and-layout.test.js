import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFormula, serializeFormula, convertFormula } from '../../src/core/index.js';
import { sameOMMLRunStyles } from '../../src/core/omml-styles.js';
import { writeOMML } from '../../src/core/omml-output.js';
import { fraction, row, script, style, symbol, text } from '../../src/core/tree.js';

const tex = String.raw;
const tree = input => parseFormula(input, 'latex').tree;
const xml = node => writeOMML(node, () => {});
const roman = value => style(symbol(value), 'normal');
const kg = style(row([symbol('k'), symbol('g')]), 'normal');

test('прямые буквы после числа образуют ровно исходный интервал', () => {
  const source = row([symbol('12'), text(' '), kg, symbol('+'), symbol('u')]);
  const restored = row([symbol('12'), text(' '), roman('k'), roman('g'), symbol('+'), symbol('u')]);
  const original = structuredClone(source);
  const output = serializeFormula(source, 'omml');
  const read = parseFormula(output.text, 'omml');
  assert.deepEqual(output.warnings, []);
  assert.deepEqual(read.warnings, []);
  assert.deepEqual(read.tree, restored);
  assert.ok(sameOMMLRunStyles(source, restored, output.text));
  assert.equal(xml(restored), xml(source));
  assert.deepEqual(source, original);
  assert.equal(sameOMMLRunStyles(source, restored, output.text + ' '), false);
});

test('число, роль, порядок, границы и цвет каждого узла проверяются независимо', () => {
  const source = row([symbol('32'), kg, symbol('+'), symbol('q')]);
  const restored = row([symbol('32'), roman('k'), roman('g'), symbol('+'), symbol('q')]);
  assert.ok(sameOMMLRunStyles(source, restored, xml(restored)));
  for (const change of [
    parts => { parts[1].body.kind = 'operator'; },
    parts => { parts[1].body = text('k'); },
    parts => { parts[2].body.value = 'G'; },
    parts => { parts[2].variant = 'bold'; },
    parts => { parts[1].color = '#102030'; },
    parts => { parts[0] = style(symbol('32'), 'normal'); },
    parts => { parts[3] = roman('+'); },
    parts => { [parts[2], parts[1]] = [parts[1], parts[2]]; },
    parts => { parts.splice(2, 1); },
    parts => { parts.splice(1, 2, roman('kg')); },
    parts => { parts.splice(2, 0, row([])); },
    parts => { parts.push(roman('g')); },
    parts => { parts[1] = style(script(symbol('k'), symbol('j'), null), 'normal'); },
  ]) {
    const changed = structuredClone(restored);
    change(changed.children);
    assert.equal(sameOMMLRunStyles(source, changed, xml(changed)), false, String(change));
    assert.equal(sameOMMLRunStyles(source, changed, xml(source)), false, String(change));
  }
  assert.equal(sameOMMLRunStyles(fraction(source, symbol('t')), fraction(symbol('t'), restored),
    xml(fraction(symbol('t'), restored))), false);
});

test('одинаковый XML не даёт разрешения отбросить иные границы', () => {
  for (const input of [
    tex`a+\mathbf{p+q}`, tex`a+\mathbf{uv}`, tex`a+\mathit{xy}`, tex`t+\mathrm{m/s}`,
    tex`p+\mathrm{a+b}`, tex`t+\mathrm{A4}`, tex`p+\mathrm{x_jy}`,
    tex`t+\mathrm{\sin v}`, tex`t+\mathrm{cos}(x)`, tex`t+\mathrm{a{}b}`,
    tex`t+\mathrm{a\text{b}}`, tex`t+\mathrm{xy}v`, tex`t+\mathrm{a\mathbf{b}}`,
    tex`u+\textcolor{red}{\mathrm{cm}}`, tex`\mathrm{a}\mathrm{bc}`, tex`\mathrm{ab}\mathrm{cd}`,
    tex`u_{\mathrm{ms}+1}`, tex`\sqrt{2\mathrm{cm}}`, tex`\mathbf{2\mathrm{cm}}`,
  ]) {
    const original = tree(input);
    const output = serializeFormula(original, 'omml');
    assert.match(output.warnings.join(' '), /структура/, input);
    const restored = parseFormula(output.text).tree;
    assert.equal(sameOMMLRunStyles(original, restored, output.text), false, input);
  }
  for (const group of [
    style(row([symbol('k'), symbol('g')]), 'normal', '#123456'),
    style(row([symbol('k'), symbol('ﬁ')]), 'normal'),
    style(row([symbol('k'), symbol('AB')]), 'normal'),
    style(row([symbol('k'), symbol('g', 'operator')]), 'normal'),
  ]) assert.match(serializeFormula(row([symbol('8'), group]), 'omml').warnings.join(' '), /структура/);
});

test('команды оформления пропускаются только в последовательности выражений', () => {
  for (const [source, expected] of [
    [tex`\displaystyle\frac47`, tex`\frac{4}{7}`],
    [tex`\textstyle\sqrt{z^2+3}`, tex`\sqrt{z^2+3}`],
    [tex`\frac{\scriptstyle u}{\scriptscriptstyle v}`, tex`\frac{u}{v}`],
    [tex`\displaystyle\sum_{j=2}^{m}r_j`, tex`\sum_{j=2}^{m}r_j`],
    [tex`\displaystyle\int_{-3}^4 u^2\,du`, tex`\int_{-3}^4 u^2\,du`],
    [tex`\displaystyle\lim_{h\to0}\frac{\sin h}{h}`, tex`\lim_{h\to0}\frac{\sin h}{h}`],
    [tex`x^{\scriptstyle j+1}`, tex`x^{j+1}`],
    [tex`p\!\!+q`, 'p+q'], [tex`v\!t`, 'vt'], [tex`\sin\! x`, tex`\sin x`],
  ]) {
    const result = convertFormula(source, 'latex', 'omml');
    assert.equal(result.source, source);
    assert.match(result.warnings.join(' '), /размера или интервала/);
    assert.doesNotMatch(result.warnings.join(' '), /структур/);
    assert.deepEqual(result.tree, tree(expected), source);
    assert.deepEqual(parseFormula(result.text).tree, result.tree, source);
  }
  assert.deepEqual(tree(tex`4\!8`).children.map(entry => entry.value), ['4', '8']);
  assert.deepEqual(tree(tex`\text{\displaystyle x\!y}`), text(tex`\displaystyle x\!y`));
  assert.match(parseFormula(tex`\displaystyleExtra z`).warnings[0], /Неизвестная команда/);
});

test('пустые позиции и соседние аргументы не удаляются вместе с оформлением', () => {
  const empty = row([]);
  const initial = tree(tex`u\textstyle{}+v`);
  assert.deepEqual(initial.children, [symbol('u'), empty, symbol('+'), symbol('v')]);
  assert.match(serializeFormula(initial, 'omml').warnings.join(' '), /структура/);
  assert.deepEqual(tree(tex`\frac{\displaystyle}{c}`).numerator, empty);
  assert.deepEqual(tree(tex`\frac{b}{\!}`).denominator, empty);
  assert.deepEqual(tree(tex`\sqrt{\!}`).body, empty);
  assert.deepEqual(tree(tex`a^{\scriptstyle}`).sup, empty);
  assert.deepEqual(tree(tex`\sum_{j=2}^m{\!}`).body, empty);
  assert.deepEqual(tree(tex`\overset{\!}{=}`).sup, empty);
  assert.deepEqual(tree(tex`\displaystyle\begin{matrix}p&\\&u\end{matrix}`).rows,
    [[symbol('p'), empty], [empty, symbol('u')]]);
  const indices = tree(tex`P_k{}^q+Q_k{}^q`);
  assert.deepEqual(indices.children[1].base, empty);
  assert.deepEqual(indices.children[4].base, empty);
  assert.deepEqual(tree(tex`\displaystyle P_k{}^q+Q_k{}^q`), indices);
  for (const source of [tex`\displaystyle`, tex`\!`, tex`\scriptstyle\textstyle`, tex`{\displaystyle}`]) {
    assert.throws(() => tree(source), /оформление/);
  }
  for (const source of [tex`\frac\displaystyle xy`, tex`\sqrt\!t`, tex`x^\scriptstyle y`, tex`\hat\!z`]) {
    assert.throws(() => tree(source), /оформления не заменяет аргумент/);
  }
});
