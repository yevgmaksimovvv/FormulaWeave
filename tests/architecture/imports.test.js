import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { build } from 'esbuild';
import { check, checkExceptions, graph, sources } from '../../scripts/boundaries.mjs';

const ui = 'src/ui/editor.js';
const core = 'src/core/fixture.js';
function sample(text, file = core, target = ui) {
  return new Map([[file, text], [target, '']]);
}

test('ядро → экран даёт имя файла, место, направление и адресат', () => {
  const files = sample("// пример\nimport { createEditor } from '../ui/editor.js'");
  assert.throws(() => check(files),
    /src\/core\/fixture\.js:2:1 — запрещён импорт core → ui \(src\/ui\/editor\.js\)/);
});

test('без исполнения кода видны реэкспорты, типы и загрузка внутри функций', () => {
  for (const code of [
    "import '../ui/editor.js'",
    "export {\n createEditor as create\n} from /* yes */ '../ui/editor.js'",
    "export * as tools from '../ui/editor.js'",
    "export * from '../ui/../ui/editor.js'",
    "if (false) import /* later */ ('../ui/editor.js')",
    'const f = () => import(`../ui/editor.js`)',
    "require('../ui/editor.js')",
    "/** @typedef {import('../ui/editor.js').Editor} E */\nexport const x = 1",
    "/** @import { Editor } from '../ui/editor.js' */\nexport const y = 2",
  ]) assert.throws(() => check(sample(code)), /core → ui/, code);
  for (const code of [
    "import type { Editor } from '../ui/editor.js'",
    "export type { Editor } from '../ui/editor.js'",
    "type Editor = import('../ui/editor.js').Editor",
    "import editor = require('../ui/editor.js')",
  ]) assert.throws(() => check(sample(code, 'src/core/example.ts')), /core → ui/, code);
});

test('import.meta доступен, неподдерживаемые import.defer и import.source дают диагностику', () => {
  assert.deepEqual(check(sample("export const url = new URL('.', import.meta.url)")), []);
  for (const phase of ['defer', 'source']) {
    const code = "export const f=()=>import." + phase + "('../ui/editor.js')";
    assert.throws(() => check(sample(code)), /src\/core\/fixture\.js:1:20 .*import\.(defer|source)/);
  }
});

test('имя свойства require допустимо, ссылки на загрузчик и его псевдонимы запрещены', () => {
  assert.deepEqual(check(sample('const obj = {require: true}; export const value = obj.require')), []);
  for (const code of [
    'const obj = {require}', 'const obj = {load: require}', 'const key = require.resolve',
    'const load = module.require', 'const load = globalThis.require',
  ]) assert.throws(() => check(sample(code)), /прямой вызов require/, code);
  assert.throws(() => check(sample("const obj = {require: require('../ui/editor.js')}")), /core → ui/);
});

test('комментарии и строки не создают связей, JS может указать на TS', () => {
  const files = sample(`// require('mathlive')
    const text = "import('../ui/editor.js')";
    /* export * from '../ui/editor.js'; */
    export { run } from './run.js';`, core, 'src/core/run.ts');
  assert.deepEqual(check(files).map(edge => edge.target), ['src/core/run.ts']);
  files.set('src/core/run.js', '');
  assert.throws(() => check(files), /однозначный путь/);
});

test('неизвестный путь, вычисляемый импорт или ошибка разбора останавливают проверку', () => {
  for (const code of [
    "import(path)", "import('../ui/' + name)", 'import(`./${name}.js`)',
    'require(name)', 'const load = require', "import 'mathlive'", "import 'node:fs'",
    "import '../../tests/ui/model.js'", "import './missing.js'", "import './unknown",
    "/// <reference path='../ui/editor.js' />",
  ]) assert.throws(() => check(sample(code)), /src\/core\/fixture\.js:1:/, code);
  for (const folder of ['unknown', '__proto__', 'constructor', 'toString']) {
    assert.throws(() => check(sample('', 'src/' + folder + '/orphan.ts')), /без правила/);
  }
});

test('положение панели рядом с моделью не разрешает импорт', () => {
  for (const [file, target] of [
    ['src/app.js', 'src/word/index.js'],
    ['src/start.js', 'src/word-tools/panel.js'],
    ['src/docx/edit.js', 'src/docx/panel.js'],
    ['src/files/model.js', 'src/files/index.js'],
    ['src/library/catalog.js', 'src/library/dialog.js'],
    ['src/ui/session.js', ui],
    ['src/session/index.js', ui],
    ['src/word-tools/transport.js', 'src/word-tools/view.js'],
    ['src/core/tree.js', 'src/ui/session.js'],
    ['src/contracts/tree.ts', 'src/core/tree.js'],
  ]) {
    const path = (file.slice(4).includes('/') ? '../' : './') + target.slice(4);
    assert.throws(() => check(sample("import '" + path + "'", file, target)), /запрещён импорт/);
  }
});

test('импорты MathLive и библиотек ZIP и XML запрещены за пределами адаптеров', () => {
  for (const [file, dependency] of [
    ['src/core/xml.js', '@xmldom/xmldom'],
    ['src/docx/xml.js', '@xmldom/xmldom'],
    ['src/docx/archive.js', 'fflate'],
    ['src/ui/editor.js', 'mathlive'],
    ['src/session/field.js', 'mathlive'],
  ]) {
    assert.throws(() => check(sample("import '" + dependency + "'", file, core)), /пакет или путь запрещён/);
  }
});

test('исключение относится к одному именованному импорту между двумя файлами', () => {
  const file = 'src/docx/math.js';
  const model = 'src/ui/model.js';
  const rules = [[file, model, ['inspectTree'], 120]];
  const line = "import {inspectTree} from '../ui/model.js';";
  const run = text => check(sample(text, file, model), rules);
  assert.equal(run(line)[0].issue, 120);
  assert.throws(() => run(''), /устаревшее исключение #120/);
  assert.throws(() => check(sample(line, 'src/docx/new.js', model), rules), /docx → ui/);
  for (const code of [
    line + line, line.replace('inspectTree', 'inspectTree, makeDraft'),
    line.replace('import', 'export'), line.replace('{inspectTree}', '* as model'),
    "import('../ui/model.js')",
  ]) assert.throws(() => run(code), /docx → ui/, code);
});

test('в сравнении с базой допустимы только удаление и сужение исключений', () => {
  const row = [core, ui, ['one', 'two'], 120];
  const smaller = [core, ui, ['one'], 120];
  checkExceptions([smaller], [row]);
  checkExceptions([], [row]);
  for (const rules of [
    [row, row], [smaller, [core, ui, ['two'], 120]], [[core, ui, ['one', 'one'], 120]],
    [[core, ui, ['extra'], 120]], [[core, ui, ['one'], 125]], [[core, 'src/ui/new.js', ['one'], 120]],
  ]) assert.throws(() => checkExceptions(rules, [row]), /исключени/);
});

test('модель, чтение файлов и обработчик DOCX не загружают экран и буфер обмена', async () => {
  const legacy = JSON.parse(readFileSync('scripts/legacy-imports.json', 'utf8'));
  assert.deepEqual(legacy, []);
  const { metafile } = await build({
    entryPoints: ['src/session/index.js', 'src/session/field.js', 'src/core/index.js', 'src/core/model.js', 'src/files/model.js', 'src/docx/processor-entry.js'],
    outdir: 'dist', bundle: true, write: false, metafile: true, format: 'esm', target: 'es2022',
  });
  const inputs = Object.keys(metafile.inputs);
  // Opening .tex uses the same range map as the core parser.
  assert.ok(inputs.includes('src/files/equation.js'));
  assert.ok(inputs.includes('src/source/snapshot.js'));
  for (const path of inputs) {
    if (path === 'src/source/snapshot.js') continue;
    if (path.startsWith('src/')) assert.match(path, /^src\/(core|contracts|files|docx|session)\//);
    else assert.doesNotMatch(path, /^node_modules\/mathlive\//);
  }
});

test('схема в документации совпадает с импортами всех модулей src', () => {
  const legacy = JSON.parse(readFileSync('scripts/legacy-imports.json', 'utf8'));
  const actual = graph(check(sources(), legacy));
  const doc = readFileSync('docs/architecture.md', 'utf8').replaceAll('\r\n', '\n');
  const expected = doc.split('```mermaid\n')[1]?.split('\n```')[0];
  assert.equal(actual, expected, 'Сверьте docs/architecture.md с npm run check:boundaries');
});
