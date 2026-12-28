import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';
import { importsOf } from './module-imports.mjs';

const allowed = {
  contracts: [],
  source: ['contracts'],
  core: ['contracts', 'source'],
  session: ['contracts', 'source', 'core'],
  docx: ['contracts', 'core'],
  files: ['contracts', 'core', 'source'],
  library: ['contracts', 'core', 'source'],
  storage: ['contracts', 'library'],
  io: ['contracts', 'files', 'docx'],
  clipboard: ['contracts', 'core'],
  hosts: ['contracts', 'core'],
  word: ['contracts', 'core', 'hosts'],
  exchange: ['contracts', 'core', 'clipboard'],
  ui: ['contracts', 'core', 'session', 'files', 'io', 'docx', 'library', 'storage'],
  wordPanel: ['contracts', 'ui', 'word', 'docx'],
  app: ['ui', 'clipboard', 'hosts'],
  wordApp: ['app', 'word', 'wordPanel'],
};

const packages = new Map([
  ['src/core/xml-dom', '@xmldom/xmldom'],
  ['src/docx/zip-codec', 'fflate'],
  ['src/ui/mathlive-field', 'mathlive'],
  ['src/ui/field-text', 'mathlive'],
]);

const extension = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const stem = file => file.replace(extension, '');

// Several 0.1.0 directories contain both rendering and data processing.
function layer(file) {
  const name = stem(file);
  if (name === 'src/app' || name === 'src/start') return 'app';
  if (name === 'src/word/app') return 'wordApp';
  if (name === 'src/ui/session') return 'session';
  if (name === 'src/library/storage') return 'storage';
  if (/^src\/(files\/io|docx\/(save|processor|worker-source))$/.test(name)) return 'io';
  if (/^src\/word\/exchange(-entry)?$/.test(name)) return 'exchange';
  if (/^src\/word-tools\/(index|transport)$/.test(name)) return 'word';
  if (name.startsWith('src/word-tools/')) return 'wordPanel';
  if (/^src\/docx\/(editor-link|filters|number-report|panel|panel-view|results|vocabulary)$/.test(name) ||
      /^src\/library\/(backup|components|dialog|format|index|toolbar)$/.test(name) ||
      name === 'src/files/index') return 'ui';
  const directory = /^src\/([^/]+)\//.exec(name)?.[1];
  if (!Object.hasOwn(allowed, directory) || ['app', 'wordPanel', 'exchange', 'wordApp'].includes(directory)) {
    throw Error(file + ' — модуль без правила. Укажите его слой в scripts/boundaries.mjs.');
  }
  return directory;
}

export function sources() {
  const files = new Map();
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = directory + '/' + entry.name;
      if (entry.isSymbolicLink()) throw Error(file + ' — ссылка в исходниках.');
      if (entry.isDirectory()) walk(file);
      else if (extension.test(file)) files.set(file, readFileSync(file, 'utf8'));
    }
  }
  if (!lstatSync('src').isDirectory()) throw Error('Ожидается каталог src без ссылок.');
  walk('src');
  return files;
}

// Require explicit extensions. A JS specifier may point to a TS source during migration.
const replacements = new Map([
  ['.js', ['.ts', '.tsx']], ['.jsx', ['.tsx']], ['.mjs', ['.mts']], ['.cjs', ['.cts']],
]);
function resolve({ file, specifier, location }, files) {
  if (packages.get(stem(file)) === specifier) return specifier;
  if (!/^\.\.?\//.test(specifier) || /[\\%?#]/.test(specifier)) {
    throw Error(location + ' — пакет или путь запрещён: ' + specifier);
  }
  const path = posix.join(posix.dirname(file), specifier);
  const variants = replacements.get(posix.extname(path)) ?? [];
  const matches = [path, ...variants.map(ext => stem(path) + ext)].filter(name => files.has(name));
  if (matches.length !== 1) {
    throw Error(location + ' — укажите однозначный путь к модулю в src с расширением: ' + specifier);
  }
  return matches[0];
}

export function check(files, exceptions = []) {
  checkExceptions(exceptions);
  const remaining = new Set(exceptions);
  const edges = [];
  for (const file of [...files.keys()].sort()) {
    const from = layer(file);
    for (const item of importsOf(file, files.get(file))) {
      const target = resolve(item, files);
      const to = files.has(target) ? layer(target) : target;
      let issue;
      if (files.has(target) && from !== to && !allowed[from].includes(to)) {
        const match = [...remaining].find(([source, destination, names]) =>
          source === file && destination === target &&
          item.names && JSON.stringify(item.names) === JSON.stringify(names));
        if (!match) {
          throw Error(item.location + ' — запрещён импорт ' + from + ' → ' + to + ' (' + target +
            '). Проверьте направление зависимости в docs/architecture.md.');
        }
        remaining.delete(match);
        issue = match[3];
      }
      edges.push({ ...item, from, to, target, issue });
    }
  }
  for (const [file, target, , issue] of remaining) {
    throw Error('Уточните или удалите устаревшее исключение #' + issue + ': ' + file + ' → ' + target);
  }
  return edges;
}

export function graph(edges) {
  const links = new Set();
  for (const { from, to, issue } of edges) {
    if (from === to) continue;
    const arrow = issue ? ' -. #' + issue + ' .-> ' : ' --> ';
    const node = to === '@xmldom/xmldom' ? 'xmldom["@xmldom/xmldom"]' : to;
    links.add('  ' + from + arrow + node);
  }
  return ['flowchart LR', ...[...links].sort()].join('\n');
}

export function checkExceptions(current, previous) {
  const seen = new Set();
  for (const [file, target, names, issue] of current) {
    const key = JSON.stringify([file, target]);
    if (seen.has(key) || !Number.isInteger(issue) || issue <= 0 ||
        !Array.isArray(names) || !names.length || new Set(names).size !== names.length) {
      throw Error('Повтор или ошибка в исключении: ' + file + ' → ' + target);
    }
    seen.add(key);
    if (!previous) continue;
    const known = previous.some(([source, destination, oldNames, task]) =>
      file === source && target === destination && task === issue &&
      names.every(name => oldNames.includes(name)));
    if (!known) {
      throw Error('Расширение исключений запрещено: ' + file + ' → ' + target);
    }
  }
}
