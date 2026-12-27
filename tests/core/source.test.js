import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { parseFormula } from '../../src/core/index.js';
import { parseLatexSource } from '../../src/core/source.js';
import { limits } from '../../src/core/tree.js';

const prefix = '\uFEFF  \\[ \r\n% Площадь 𝑥^2, α, е\u0308\r\n\\label{first} 𝑥^2 + 𝑥^';
const suffix = ' + β^3  \\mystery{𝑥^2} % 𝑥^2\r\n \\] \t';
const input = prefix + '2' + suffix;
const powers = snapshot => snapshot.tree.children.filter(node => node.type === 'script');

for (const unit of ['utf8', 'utf16']) {
  const size = text => unit === 'utf8' ? Buffer.byteLength(text) : text.length;
  const encode = text => Buffer.from(text, unit === 'utf8' ? 'utf8' : 'utf16le');
  test(unit + ' — меняется только выбранная степень, соседние байты и отмена точны', () => {
    const original = parseLatexSource(input);
    const parsed = parseFormula(input, 'latex');
    assert.deepEqual(original.tree, parsed.tree);
    assert.deepEqual(original.warnings, parsed.warnings);
    const [first, second, third, hidden] = powers(original);
    assert.deepEqual(first, second);
    const target = original.rangeOf(second.sup, unit);
    assert.equal(target.start, size(prefix));
    assert.equal(target.end, size(prefix + '2'));
    assert.equal(original.rangeOf(second, unit).start, size(prefix) - size('𝑥^'));
    assert.equal(original.rangeOf(second.base, unit).end, size(prefix) - 1);
    assert.notEqual(target.nodeId, original.rangeOf(first.sup, unit).nodeId);
    assert.equal(original.rangeOf(hidden.sup, unit), null);
    const edit = original.replaceExponent(structuredClone(target), '2', '127');
    assert.equal(edit.ok, true);
    const changed = edit.snapshot;
    assert.notEqual(changed.version, original.version);
    assert.equal(changed.source, prefix + '{127}' + suffix);
    const bytes = encode(changed.source);
    assert.deepEqual(bytes.subarray(0, encode(prefix).length), encode(prefix));
    assert.deepEqual(bytes.subarray(-encode(suffix).length), encode(suffix));
    const [a, b, c] = powers(changed);
    assert.equal(a.sup.value, '2');
    assert.equal(b.sup.value, '127');
    assert.equal(changed.rangeOf(b.sup, unit).start, size(prefix + '{'));
    assert.equal(changed.rangeOf(b.sup, unit).end, size(prefix + '{127'));
    assert.equal(changed.rangeOf(c.sup, unit).start, original.rangeOf(third.sup, unit).start + 4);
    assert.equal(changed.rangeOf(second.sup, unit), null);
    assert.deepEqual(changed.replaceExponent(target, '2', '3'), { ok: false, reason: 'stale' });
    const undo = edit.undo(changed);
    assert.equal(undo.ok, true);
    assert.deepEqual(encode(undo.snapshot.source), encode(input));
    assert.equal(undo.snapshot.replaceExponent(target, '2', '3').reason, 'stale');
    assert.equal(edit.undo(undo.snapshot).reason, 'stale');
    assert.equal(original.source, input);
  });
}

test('границы графем, группы, порядки индексов и объединённые цифры', () => {
  const snapshot = parseLatexSource('е\u0308^2 + \\frac{123^2}{y_1^{ 45 }}');
  const [accented, , fraction] = snapshot.tree.children;
  const slice = node => {
    const { start, end } = snapshot.rangeOf(node, 'utf16');
    return snapshot.source.slice(start, end);
  };
  assert.equal(slice(accented.base), 'е\u0308');
  assert.equal(snapshot.rangeOf(accented.base.body, 'utf16'), null);
  assert.equal(slice(fraction), '\\frac{123^2}{y_1^{ 45 }}');
  assert.equal(slice(fraction.numerator), '123^2');
  assert.equal(slice(fraction.numerator.base), '123');
  assert.equal(slice(fraction.denominator.sup), '45');
  const r = snapshot.rangeOf(fraction.denominator.sup, 'utf16');
  assert.equal(snapshot.replaceExponent(r, '45', '6').snapshot.source, 'е\u0308^2 + \\frac{123^2}{y_1^{ 6 }}');
});

test('подмена координат, середина 𝑥, другой снимок и несколько совпадений дают отказ', () => {
  const snapshot = parseLatexSource('𝑥^2+𝑥^2');
  const [left, right] = powers(snapshot);
  const a = snapshot.rangeOf(left.sup, 'utf16');
  const b = snapshot.rangeOf(right.sup, 'utf16');
  assert.equal(snapshot.replaceExponent({ ...a, end: b.end }, '2', '3').reason, 'ambiguous');
  for (const patch of [
    { start: 1 }, { start: 4, end: 5, unit: 'utf8' }, { start: 5, end: 6 },
    { nodeId: b.nodeId }, { start: -1 }, { end: 4.5 }, { unit: 'characters' }, { end: Infinity },
  ]) assert.equal(snapshot.replaceExponent({ ...a, ...patch }, '2', '3').ok, false);
  assert.equal(snapshot.replaceExponent(a, '5', '3').reason, 'mismatch');
  for (const value of ['', -1, '3+2', '\\input{x}', '23\n']) {
    assert.equal(snapshot.replaceExponent(a, '2', value).reason, 'invalid');
  }
  assert.equal(parseLatexSource(snapshot.source).replaceExponent(a, '2', '3').reason, 'stale');
  assert.equal(snapshot.rangeOf(structuredClone(left.sup), 'utf16'), null);
  assert.throws(() => { left.sup.value = '8'; }, TypeError);
  assert.throws(() => { snapshot.tree.children.pop(); }, TypeError);
  assert.throws(() => { a.start = 1; }, TypeError);
  assert.equal(snapshot.source, '𝑥^2+𝑥^2');
});

test('неизвестные фрагменты, метки и неполные выражения остаются в исходнике', () => {
  for (const source of [
    '\\label{x^2}', '\\mystery{a}{x^2}', '\\verb|x^2|', '\\def\\f{x^2}',
    'x^{1% текст\r\n2}', 'x^2\u0301', '\\text{x^2}', 'x²', 'x_2', 'x^{}', '{}^2', '\\sum^2 x',
  ]) {
    const snapshot = parseLatexSource(source);
    assert.equal(snapshot.source, source);
    assert.deepEqual(snapshot.tree, parseFormula(source, 'latex').tree);
    function check(node) {
      if (!node || typeof node !== 'object') return;
      const r = snapshot.rangeOf(node, 'utf16');
      if (r) assert.equal(snapshot.replaceExponent(r, source.slice(r.start, r.end), '3').ok, false, source);
      Object.values(node).forEach(check);
    }
    check(snapshot.tree);
  }
  for (const source of ['x^2 + y^{', '\ud800', '% только комментарий', '']) {
    const snapshot = parseLatexSource(source);
    assert.equal(snapshot.source, source);
    assert.equal(snapshot.tree, null);
    assert.ok(snapshot.warnings.length);
    assert.equal(snapshot.rangeOf({}, 'utf16'), null);
  }
});

function checkOpaque(fragment, before = '\\label{first}𝑥^2+') {
  const source = before + fragment;
  const parsed = parseFormula(source, 'latex');
  const snapshot = parseLatexSource(source);
  assert.deepEqual(snapshot.tree, parsed.tree);
  assert.deepEqual(snapshot.warnings, parsed.warnings);
  const scripts = [];
  function collect(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'script') scripts.push(node);
    Object.values(node).forEach(collect);
  }
  collect(snapshot.tree);
  const [valid, ...hidden] = scripts;
  assert.ok(hidden.length > 0, fragment);
  for (const unit of ['utf8', 'utf16']) {
    for (const node of hidden) assert.equal(snapshot.rangeOf(node.sup, unit), null, fragment);
    const target = snapshot.rangeOf(valid.sup, unit);
    const edit = snapshot.replaceExponent(target, '2', '3');
    assert.equal(edit.snapshot.source, before.replace('^2', '^3') + fragment);
    assert.equal(edit.undo(edit.snapshot).snapshot.source, source);
  }
}

test('определения, неизвестные аргументы и окружения не дают адресов для правки', () => {
  for (const fragment of [
    '\\newcommand{\\foo}[1]{x^2}',
    '\\unknown{a}[x^2]{z^2}',
    '\\unknown{a}% комментарий\r\n [b]{\\frac{x^2}{y^2}}',
    '\\begin{verbatim}\r\nx^2\r\n\\end{verbatim}',
    '\\begin{custom}x^2+\\begin{equation}z^2\\end{equation}\\end{custom}',
  ]) checkOpaque(fragment);
});

test('неоднозначный перенос матрицы ограничивает привязку, обычная строка остаётся доступной', () => {
  const first = '\\begin{matrix}x^2\\\\';
  const end = '\\end{matrix}';
  for (const row of ['[y^2]z^2', '*y^2+z^2', '* [y^2]z^2', '% строка\r\n [y^2]z^2']) {
    checkOpaque(row + end, first);
  }
  for (const row of ['y^2', '{[y^2]}', '\\lbrack y^2\\rbrack']) {
    const snapshot = parseLatexSource(first + row + end);
    const cell = snapshot.tree.rows[1][0];
    const power = cell.type === 'fence' ? cell.body : cell;
    const target = snapshot.rangeOf(power.sup, 'utf8');
    const edit = snapshot.replaceExponent(target, '2', '3');
    assert.equal(edit.snapshot.source, first + row.replace('^2', '^3') + end);
  }
});

test('после удаления комментариев склеенное имя команды не подтверждает диапазоны', () => {
  for (const eol of ['\r\n', '\r', '\n']) {
    checkOpaque('\\fr%a' + eol + 'ac{x^2}{y^2}');
    checkOpaque('\\fr%a' + eol + '%b' + eol + 'ac{x^2}{y^2}');
  }
  checkOpaque('\\fr%a\n%b\r%c\r\nac{x^2}{y^2}');
  checkOpaque('\\al%a\n%b\npha^2');
  checkOpaque('\\la%a\n%b\nbel{first}x^2');
  checkOpaque('\\displ%a\n%b\naystyle x^2');

  const source = '\\frac%a\r\n%b\r\n{x^2}{y^2}';
  const snapshot = parseLatexSource(source);
  const target = snapshot.rangeOf(snapshot.tree.denominator.sup, 'utf8');
  assert.equal(snapshot.replaceExponent(target, '2', '3').snapshot.source, '\\frac%a\r\n%b\r\n{x^2}{y^3}');
});

test('после превышения предела исходная запись остаётся доступна для правки', () => {
  const source = '\\begin{equation}x^2\\label{first}\\end{equation}'.padEnd(limits.source);
  const current = parseLatexSource(source);
  const power = current.tree.rows[0][0].children[0];
  const r = current.rangeOf(power.sup, 'utf16');
  assert.equal(current.replaceExponent(r, '2', '30').ok, false);
  assert.equal(current.source, source);
  const edit = current.replaceExponent(r, '2', '3');
  assert.equal(edit.snapshot.source, '\\begin{equation}x^3\\label{first}\\end{equation}'.padEnd(limits.source));
});

test('вставленный разделитель после комментария не сдвигает координаты', () => {
  const source = '\\alpha% 𝑥^2\r\nx^% 2\r\n 2 \\%';
  const snapshot = parseLatexSource(source);
  const [power] = powers(snapshot);
  const r = snapshot.rangeOf(power.sup, 'utf16');
  assert.equal(r.start, source.lastIndexOf('2'));
  assert.equal(snapshot.replaceExponent(r, '2', '3').snapshot.source, '\\alpha% 𝑥^2\r\nx^% 2\r\n 3 \\%');
});

test('свежая сборка механизма — степень 2 → 3, отказ по старой версии, возврат к 2', async () => {
  const bundle = await build({
    entryPoints: ['src/core/source.js'], bundle: true, write: false, format: 'esm', target: 'es2022',
  });
  const api = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
  const original = api.parseLatexSource(input);
  const target = original.rangeOf(powers(original)[1].sup, 'utf8');
  const edit = original.replaceExponent(target, '2', '3');
  assert.equal(edit.snapshot.source, prefix + '3' + suffix);
  assert.equal(edit.snapshot.replaceExponent(target, '3', '4').reason, 'stale');
  assert.equal(edit.undo(edit.snapshot).snapshot.source, input);
});
