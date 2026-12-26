// The file is a versioned set of recipes, never a second, potentially
// contradictory tree. Rebuild every expression with the editor's input checks.
export const limits = Object.freeze({items: 200, name: 72, bytes: 2 * 1024 * 1024, source: 262144});
const formats = new Set(['latex', 'ascii', 'unicodemath', 'omml', 'mathml']);
export const faces = Object.freeze(['normal', 'bold', 'italic', 'bold-italic']);
const encoder = new TextEncoder();
const invalid = 'Проверьте файл библиотеки. Нужен JSON, сохранённый в FormulaWeave.';
const oversized = 'В библиотеке может быть до 200 формул и 262 144 знаков исходного текста. Размер JSON ограничен 2 МБ.';
const duplicate = 'Это имя уже занято. Выберите другое имя или обновите существующую запись в библиотеке.';

function assert(value, message = invalid) {
  if (!value) throw new Error(message);
}

function fields(data, keys) {
  assert(data && typeof data === 'object' && !Array.isArray(data));
  assert(Object.keys(data).length === keys.length && keys.every(key => Object.hasOwn(data, key)));
}

const normalize = text => text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');

export function cleanName(value) {
  assert(typeof value === 'string' && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value),
    'Уберите из названия переносы строк и невидимые знаки.');
  const name = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  assert(name.length && name.length <= limits.name && /[\p{L}\p{N}\p{P}\p{S}]/u.test(name),
    'Введите название длиной до 72 знаков.');
  return name;
}

export function searchLibrary(items, query) {
  const part = normalize(query);
  return part ? items.filter(item => normalize(item.name).includes(part) ||
    normalize(item.source).includes(part)) : items;
}

function readItem(raw) {
  const keys = ['name', 'format', 'source', 'variant', 'color'];
  if (raw?.review === true) keys.push('review');
  fields(raw, keys);
  const {name, format, source, variant, color} = raw;
  assert(formats.has(format) && typeof source === 'string' && source.trim());
  assert(variant === null || faces.includes(variant));
  assert(color === null || typeof color === 'string' && /^#[\dA-F]{6}$/u.test(color));
  const item = {name:cleanName(name), format, source, variant, color};
  if (raw.review) item.review = true;
  return Object.freeze(item);
}

function checked(items) {
  assert(Array.isArray(items));
  assert(items.length <= limits.items, oversized);
  const names = new Set();
  let length = 0;
  return Object.freeze(items.map(raw => {
    const item = readItem(raw);
    length += item.source.length;
    assert(length <= limits.source, oversized);
    const key = normalize(item.name);
    assert(!names.has(key), duplicate);
    names.add(key);
    return item;
  }));
}

export function addItem(items, item, at = 0) {
  return checked([...items.slice(0, at), item, ...items.slice(at)]);
}

export function replaceItem(items, before, after) {
  assert(items.includes(before), 'Список формул изменился. Выберите запись заново.');
  return checked(items.map(item => item === before ? after : item));
}

// An imported name never identifies a target for replacement. Reserve *all*
// original names first so e.g. x, x (2) do not compete for the same suffix.
export function planMerge(current, incoming) {
  const byName = new Map(current.map(item => [normalize(item.name), item]));
  const reserved = new Set([...byName.keys(), ...incoming.map(item => normalize(item.name))]);
  const additions = [];
  let skipped = 0;
  for (const item of incoming) {
    const old = byName.get(normalize(item.name));
    if (old && old.format === item.format && old.source === item.source &&
        old.color === item.color && old.variant === item.variant && old.review === item.review) {
      skipped++;
      continue;
    }
    let name = item.name;
    if (old) {
      let number = 2;
      do {
        const suffix = ' (' + number++ + ')';
        const stem = item.name.slice(0, limits.name - suffix.length).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
        name = stem + suffix;
      } while (reserved.has(normalize(name)));
      reserved.add(normalize(name));
    }
    additions.push({item: {...item, name}, renamedFrom: old ? item.name : ''});
  }
  return {next: checked([...additions.map(change => change.item), ...current]), additions, skipped};
}

async function digest(payload) {
  // Integrity against accidental edits only. The checksum does not authenticate
  // a sender, so a valid file still goes through full parsing and a preview.
  const bytes = encoder.encode(JSON.stringify(payload));
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(result)].map(value => value.toString(16).padStart(2, '0')).join('');
}

function payload(items) {
  return {application: 'FormulaWeave', version: 1, items};
}

export async function encodeLibrary(items) {
  const content = payload(checked(items));
  const text = JSON.stringify({...content, checksum: await digest(content)}, null, 2) + '\n';
  assert(encoder.encode(text).length <= limits.bytes, oversized);
  return text;
}

// Check whole expressions between turns. A microtask alone would keep input
// and paint queued until the last record. A timer guarantees a second route
// if background tasks are delayed, unsupported or rejected by the host.
function nextTurn() {
  return new Promise(resolve => {
    let timer, done = false;
    function resume() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    }
    function fallback() {
      if (done) return;
      clearTimeout(timer);
      timer = setTimeout(resume, 0);
    }
    try {
      if (typeof globalThis.scheduler?.postTask !== 'function') return fallback();
      timer = setTimeout(resume, 50);
      globalThis.scheduler.postTask(resume, {priority:'background'}).catch(fallback);
    } catch { fallback(); }
  });
}

export async function decodeLibrary(text, readFormula, signal) {
  signal?.throwIfAborted();
  assert(typeof text === 'string');
  assert(text.length <= limits.bytes && encoder.encode(text).length <= limits.bytes, oversized);
  let file;
  try { file = JSON.parse(text); }
  catch { throw new Error(invalid); }
  fields(file, ['application', 'version', 'items', 'checksum']);
  assert(file.application === 'FormulaWeave' && typeof file.checksum === 'string');
  assert(file.version === 1, 'Эта версия файла библиотеки не поддерживается.');
  const items = checked(file.items);
  // A file with duplicate JSON keys has no unique interpretation. Every item
  // is flat. Count actual separators outside strings, including for escaped
  // spellings of a key, and compare with the validated field count.
  let keys = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ':') keys++;
  }
  assert(keys === 4 + items.reduce((sum, item) => sum + Object.keys(item).length, 0));
  assert(await digest(payload(items)) === file.checksum,
    'Контрольная сумма не совпадает. Возьмите исходную резервную копию.');
  // The bounds also cover coarse clocks. Do not publish any items until the
  // final formula has passed the same synchronous parser as the first one.
  let start = performance.now(), count = 0;
  for (const [index, item] of items.entries()) {
    signal?.throwIfAborted();
    try { readFormula(item, index); }
    catch (error) { throw new Error('В записи «' + item.name + '» есть ошибка. ' + error.message); }
    if (index + 1 < items.length && (++count >= 32 || performance.now() - start >= 5)) {
      await nextTurn();
      start = performance.now();
      count = 0;
    }
  }
  signal?.throwIfAborted();
  return items;
}

export async function readBackup(file, readFormula, signal) {
  signal?.throwIfAborted();
  assert(file?.size > 0);
  assert(file.size <= limits.bytes, oversized);
  let text;
  try { text = new TextDecoder('utf-8', {fatal:true}).decode(await file.arrayBuffer()); }
  catch { throw new Error('Не удалось прочитать файл. Выберите резервную копию в кодировке UTF-8.'); }
  return decodeLibrary(text, readFormula, signal);
}
