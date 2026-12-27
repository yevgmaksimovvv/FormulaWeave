import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

function checkFiles(fileNames, expected) {
  const actual = new Set(fileNames.map(file => resolve(file)));
  for (const file of expected) {
    assert.ok(actual.has(resolve(file)), `TypeScript пропустил ${file}. Проверьте include и одноимённые файлы.`);
  }
}

test('строгая проверка охватывает исходники TypeScript, дерево на JS и примеры вызовов', () => {
  const { config, error } = ts.readConfigFile('tsconfig.typecheck.json', ts.sys.readFile);
  assert.ifError(error);
  const { fileNames, options, errors } = ts.parseJsonConfigFileContent(config, ts.sys, '.');
  assert.deepEqual(errors, []);
  for (const flag of ['strict', 'allowJs', 'checkJs', 'noEmit']) assert.equal(options[flag], true, flag);
  assert.notEqual(options.noCheck, true);

  const expected = [
    'src/core/tree.js', 'src/core/records.js', 'src/core/result.js', 'src/contracts/input.js',
    'src/core/index.js', 'src/core/inspection.js', 'src/core/arguments.js',
    'src/core/xml.js', 'src/core/model.js', 'src/core/preview.js',
    'tests/types/tree.ts', 'tests/types/formula.ts', 'tests/types/conversion.ts',
  ];
  for (const dir of ['src', 'tests/types']) {
    for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (file.isFile() && /\.(?:[cm]?ts|tsx)$/.test(file.name)) expected.push(resolve(file.parentPath, file.name));
    }
  }
  checkFiles(fileNames, expected);
});

test('одноимённый .ts не позволяет молча пропустить .tsx', () => {
  const files = ['src/contracts/sample.ts', 'src/contracts/sample.tsx'];
  const host = { ...ts.sys, readDirectory: () => files };
  const { fileNames } = ts.parseJsonConfigFileContent({ include: ['src/**/*'] }, host, '.');
  assert.throws(() => checkFiles(fileNames, files), /sample\.tsx/);
});
