import { fraction } from './samples.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeEquation } from '../../src/clipboard/docs.js';
import { DOCS_MIME, readClipboardData, readDocsEquation, readFormulaPaste } from '../../src/clipboard/index.js';

// Рукописные минимальные входы для проверки границ разбора.
const plain = String.raw`{"data":"{\"resolved\":{\"dsl_spacers\":\"\\u001aj+8\\u001e\",\"dsl_styleslices\":[{\"stsl_type\":\"equation_function\",\"stsl_styles\":[]}]}}"}`;
const text = String.raw`{"data":"{\"resolved\":{\"dsl_spacers\":\"abc\"}}"}`;
const core = {
  serializeFormula(tree, format) {
    assert.equal(format, 'latex');
    return { text: tree.type === 'fraction' ? '\\frac{m}{4}' : 'j+8', warnings: ['Тест'] };
  },
};

function paste(payload, types = [DOCS_MIME, 'text/html', 'text/plain']) {
  const reads = [];
  const clipboardData = { types, getData(type) { reads.push(type); return payload; } };
  return { type: 'paste', clipboardData, reads };
}

test('Вставка читает только целую формулу и сохраняет дерево, исходную запись и предупреждения', () => {
  const event = paste(fraction);
  const formula = readFormulaPaste(event, core);
  assert.equal(formula.kind, 'formula');
  assert.equal(formula.origin, 'docs');
  assert.equal(formula.format, 'latex');
  assert.equal(formula.source, '\\frac{m}{4}');
  assert.equal(formula.tree.type, 'fraction');
  assert.equal(formula.tree.numerator.value, 'm');
  assert.equal(formula.tree.denominator.value, '4');
  assert.equal(formula.tree.bar, 'bar');
  assert.match(formula.hint, /оформление/);
  assert.deepEqual(formula.warnings, ['Тест']);
  assert.deepEqual(event.reads, [DOCS_MIME]);
  assert.deepEqual(readClipboardData(paste(fraction).clipboardData, core), readDocsEquation(fraction, core));
  assert.equal(readDocsEquation(plain, core).tree.children[2].value, '8');
});

test('Штатный путь для обычного текста, изображения и уже обработанных событий', () => {
  for (const types of [[], ['text/plain'], ['text/html', 'text/plain'], ['Files', 'image/png']]) {
    const event = paste('unused', types);
    assert.deepEqual(readFormulaPaste(event, core), { kind: 'pass' });
    assert.deepEqual(event.reads, []);
  }
  assert.equal(readFormulaPaste(paste(text), core).kind, 'pass');
  assert.throws(() => readDocsEquation(text, core), /целой/);
  assert.equal(readFormulaPaste(null, core).kind, 'pass');
  assert.equal(readFormulaPaste({ ...paste(fraction), type: 'copy' }, core).kind, 'pass');
  assert.equal(readFormulaPaste({ ...paste(fraction), defaultPrevented: true }, core).kind, 'pass');
  assert.equal(readFormulaPaste(paste(fraction, [DOCS_MIME, 'Files']), core).kind, 'blocked');
});

test('Отказ без чтения упрощённого текста и без вывода фрагментов чужих данных', () => {
  const corrupt = [
    null, '', true, {}, 'null', '[]', '{}', '{"data":{}}', '{"data":"[]"}',
    '{"data":"{broken-private"}', '['.repeat(65) + ']'.repeat(65), ' '.repeat(524289),
    plain.replace('j+8', 'j;8'), plain.replace('j+8', '\\\\u001f'),
    plain.replace('j+8', 'j\\\\u001e\\\\u001ak'), plain.replace('j+8', 'j\\\\u001e k\\\\u001al'),
    plain.replace('\\\\u001a', 'foo\\\\u001a'), plain.replace('\\\\u001e', '\\\\u001e\\\\n'),
    plain.replace('equation_function', 'other'), plain.replace('stsl_styles', 'wrong'),
    plain.replace('dsl_styleslices', 'other'), plain.replace('[]', '{}'),
    plain.replace('[]', '[false]'), plain.replace('resolved', 'unrelated'),
    plain.replace('{"data"', '{"data":"{}","data"'),
    fraction.replace('{"data"', '{"meta":1,"meta":2,"data"'),
    fraction.replace('{"data"', '{"meta":1,"m\\u0065ta":2,"data"'),
    fraction.replace('{"data"', '{"extra":[{"id":0,"id":1}],"data"'),
    fraction.replace('{\\"resolved\\"', '{\\"meta\\":1,\\"meta\\":2,\\"resolved\\"'),
    fraction.replace('\\"eqfs_c\\":', '\\"eqfs_c\\":null,\\"eqfs_c\\":'),
    fraction.replace('\\"stsl_type\\":', '\\"stsl_type\\":\\"other\\",\\"stsl_type\\":'),
    fraction.replace('\\"stsl_styles\\":', '\\"stsl_styles\\":[],\\"stsl_styles\\":'),
    fraction.replace('\\"dsl_styleslices\\":', '\\"dsl_styleslices\\":[],\\"dsl_styleslices\\":'),
    fraction.replace('\\"eqfs_c\\":', '\\"eqfs_\\\\u0063\\":null,\\"eqfs_c\\":'),
    plain.replace('{"data"', '{"d\\u0061ta":"{}","data"'),
    plain.replace('{\\"dsl_spacers\\"', '{\\"dsl_spacers\\":null,\\"dsl_spacers\\"'),
    plain.replace('[{\\"stsl_type\\"', '[{\\"stsl_type\\":\\"equation_function\\",\\"stsl_styles\\":[]},{\\"stsl_type\\"'),
    fraction.replace('frac', 'private'), fraction.replace('eqfs_c', 'other'),
    fraction.replace('null,', ''), fraction.replace('null,', 'null,null,'),
    fraction.replace('frac', 'sqrt'), fraction.replace('frac', 'log'),
  ];
  for (const payload of corrupt) {
    const event = paste(payload);
    const result = readFormulaPaste(event, core);
    assert.equal(result.kind, 'blocked');
    assert.doesNotMatch(result.error, /private|eqfs|spacers|resolved|frac/);
    assert.deepEqual(event.reads, [DOCS_MIME]);
    assert.throws(() => readDocsEquation(payload, core));
  }
  const bad = () => { throw new Error('private'); };
  const error = readFormulaPaste(paste(plain), { serializeFormula: bad });
  assert.equal(error.kind, 'blocked');
  assert.doesNotMatch(error.error, /private/);
  const denied = paste(fraction);
  denied.clipboardData.getData = bad;
  assert.equal(readFormulaPaste(denied, core).kind, 'blocked');
  assert.throws(() => readClipboardData(denied.clipboardData, core), /Google/);
});

const frac = { eqfs_c: '\\frac' }, sqrt = { eqfs_c: '\\sqrt' }, theta = { eqfs_c: '\\theta' };

test('Порядок вложенных аргументов, многозначное число и степень корня', () => {
  const f = decodeEquation('\x1a\x19\x19k-5\x1b\x1d91\x1b\x1e', [null, frac, sqrt]);
  assert.equal(f.type, 'fraction');
  assert.equal(f.numerator.type, 'root');
  assert.equal(f.numerator.degree, null);
  assert.deepEqual(f.numerator.body.children.map(x => x.value), ['k', '−', '5']);
  assert.deepEqual(f.denominator, { type: 'symbol', kind: 'number', value: '91' });
  const r = decodeEquation('\x1a\x197\x1dv\x1b\x1e', [null, { eqfs_c: '\\rootof' }]);
  assert.equal(r.degree.value, '7');
  assert.equal(r.body.value, 'v');
});

test('Позиции UTF-16, известные буквы и знак сравнения', () => {
  const slots = [null, null, null, theta, { eqfs_c: '\\alpha' }, { eqfs_c: '\\leq' },
    { eqfs_c: '\\gamma' }, { eqfs_c: '\\beta' }];
  const tree = decodeEquation('\x1a𝑤\x1f\x1f\x1f\x1f\x1f\x1e', slots);
  assert.deepEqual(tree.children.map(x => x.value), ['𝑤', 'θ', 'α', '≤', 'γ', 'β']);
  assert.equal(tree.children[3].kind, 'operator');
  assert.throws(() => decodeEquation('\x1a𝑤\x1f\x1e', [null, null, theta]));
});

test('Верхний и нижний индексы различаются, пределы суммы и интеграла оставлены при знаке', () => {
  const combo = decodeEquation('\x1a\x19k\x1d8\x1d4\x1b\x1e', [null, { eqfs_c: '\\subsuperscript' }]);
  assert.equal(combo.type, 'script');
  assert.equal(combo.sub.value, '8');
  assert.equal(combo.sup.value, '4');
  for (const [command, index, absent] of [['\\subscript', 'sub', 'sup'], ['\\superscript', 'sup', 'sub']]) {
    const tree = decodeEquation('\x1a\x19z\x1d9\x1b\x1e', [null, { eqfs_c: command }]);
    assert.equal(tree[index].value, '9');
    assert.equal(tree[absent], null);
  }
  for (const [command, sign, placement] of [['\\sumab', '∑', 'limits'], ['\\intab', '∫', 'side']]) {
    const tree = decodeEquation('\x1a\x19b\x1dc\x1bq\x1e', [null, { eqfs_c: command }]);
    const [op, next] = tree.children;
    assert.equal(op.type, 'nary');
    assert.equal(op.operator, sign);
    assert.equal(op.position, placement);
    assert.equal(op.sub.value, 'b');
    assert.equal(op.sup.value, 'c');
    assert.deepEqual(op.body.children, []);
    assert.equal(next.value, 'q');
  }
});

test('Функции разрешены только по точному имени', () => {
  const sin = decodeEquation('\x1a\x1f(w)\x1e', [null, { eqfs_c: '\\sin' }]);
  assert.equal(sin.children[0].name.value, 'sin');
  const log = decodeEquation('\x1a\x19\x1f\x1d5\x1bb\x1e', [null, { eqfs_c: '\\subscript' }, { eqfs_c: '\\log' }]);
  assert.equal(log.children[0].name.base.value, 'log');
  assert.equal(log.children[0].name.sub.value, '5');
  for (const name of ['', 'null', '\\newcommand', '\\sqrt', '\\gamma ', '__proto__', 'constructor', 4]) {
    assert.throws(() => decodeEquation('\x1a\x1f\x1e', [null, { eqfs_c: name }]));
  }
});

test('Повреждение, лишние разделители, команды в тексте и превышение ограничений', () => {
  for (const malformed of ['', 'a', '\x1a\x1e', '\x1a\x1f\x1e', '\x1a\x19q\x1b\x1e',
    '\x1a()\x1e\x1a()\x1e', '\x1a\x1da\x1e', '\x1a(a\x1e', '\x1a)\x1e',
    '\x1a\ud800\x1e', '\x1a\\frac{q}{5}\x1e', '\x1a<tag>\x1e', '\x1a' + 'x'.repeat(4095) + '\x1e']) {
    assert.throws(() => decodeEquation(malformed, []));
  }
  for (const invalid of ['\x1d7', 'a\x1d', 'a', 'a\x1db\x1dc', 'a\x1db\x1b', 'a\x1bb']) {
    assert.throws(() => decodeEquation('\x1a\x19' + invalid + '\x1b\x1e', [null, frac]));
  }
  assert.throws(() => decodeEquation('\x1aw\x1e', [null, null, null, null]));
  assert.throws(() => decodeEquation('\x1aw\x1e', [null, theta]));
  assert.throws(() => decodeEquation('\x1a' + '\x1f'.repeat(513) + '\x1e', [null, ...Array(513).fill(theta)]));
  assert.throws(() => decodeEquation('\x1a' + '\x19'.repeat(21) + 'x' + '\x1b'.repeat(21) + '\x1e',
    [null, ...Array(21).fill(sqrt)]));
});
