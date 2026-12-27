import { inflateExact, writeZip } from './zip-codec.js';

const MiB = 1024 * 1024;
export const limits = Object.freeze({
  archive: 50 * MiB, expanded: 110 * MiB, entry: 40 * MiB, files: 1800,
  xml: 12 * MiB, xmlTotal: 32 * MiB, elements: 240_000, depth: 100,
  formula: 128 * 1024, objects: 15_000, edits: 5_000,
});

/**
 * @param {unknown} ok
 * @param {string} [message]
 * @returns {asserts ok}
 */
export function check(ok, message = 'Повреждён ZIP или расходятся заголовки его частей.') {
  if (!ok) throw new Error(message);
}

/**
 * @param {Uint8Array} left
 * @param {Uint8Array} right
 */
export function sameBytes(left, right) {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
  return true;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let k = 0; k < 8; k++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

/** @param {Uint8Array} bytes */
function crc32(bytes) {
  let sum = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) sum = (sum >>> 8) ^ crcTable[(sum ^ bytes[i]) & 255];
  return ~sum >>> 0;
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** @param {string} name */
export function partKey(name) {
  check(name.length <= 1024 && !/[\\?#:\u0000-\u001f\u007f\ufeff]/u.test(name),
    'Недопустимое имя части DOCX.');
  const pieces = name.split('/');
  return pieces.map(piece => {
    let value;
    try {
      value = decodeURIComponent(piece);
    } catch {
      throw new Error('Повреждена запись имени части DOCX.');
    }
    check(value && !/[\\/#?:%\u0000-\u001f\u007f\ufeff]|[. ]$/u.test(value),
      'Неоднозначный или небезопасный путь в DOCX.');
    return value.normalize('NFC').toLowerCase();
  }).join('/');
}

/** @param {Uint8Array} bytes */
function readArchive(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  /** @param {number} at */
  const u16 = at => view.getUint16(at, true);
  /** @param {number} at */
  const u32 = at => view.getUint32(at, true);
  /**
   * @param {number} start
   * @param {number} end
   */
  const verifyExtras = (start, end) => {
    for (let i = start; i < end;) {
      check(i + 4 <= end);
      // ZIP64, encrypted data and a second representation of the path.
      check(![1, 0x9901, 0x7075].includes(u16(i)), 'Неподдерживаемые дополнительные поля ZIP.');
      i += 4 + u16(i + 2);
      check(i <= end);
    }
  };

  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65557); at--) {
    if (u32(at) === 0x06054b50 && at + 22 + u16(at + 20) === bytes.length) {
      check(end === -1, 'Найдено несколько каталогов ZIP.');
      end = at;
    }
  }
  check(end >= 0, 'Не найден каталог ZIP. Выберите незашифрованный файл DOCX.');
  const count = u16(end + 10);
  const directory = u32(end + 16);
  check(u32(end + 4) === 0 && u16(end + 8) === count, 'Многотомный ZIP не поддерживается.');
  check(count > 0 && count <= limits.files, 'Недопустимое количество частей ZIP.');
  check(directory + u32(end + 12) === end);

  const entries = [];
  const names = new Set();
  let total = 0;
  let at = directory;
  for (let n = 0; n < count; n++) {
    check(at + 46 <= end && u32(at) === 0x02014b50 && u16(at + 34) === 0);
    const flags = u16(at + 8);
    const method = u16(at + 10);
    const sum = u32(at + 16);
    const packed = u32(at + 20);
    const size = u32(at + 24);
    const nameSize = u16(at + 28);
    const nameEnd = at + 46 + nameSize;
    const extraEnd = nameEnd + u16(at + 30);
    const next = extraEnd + u16(at + 32);
    const local = u32(at + 42);
    check(next <= end && local + 30 <= directory && u32(local) === 0x04034b50);
    check(!((flags | u16(local + 6)) & 0x2041), 'Зашифрованные части ZIP не поддерживаются.');
    check((flags & ~0x080e) === 0 && (method === 8 || method === 0),
      'Метод сжатия или флаги ZIP не поддерживаются.');
    check(flags === u16(local + 6) && method === u16(local + 8) && nameSize === u16(local + 26));
    const offset = local + 30 + nameSize + u16(local + 28);
    let finish = offset + packed;
    check(finish <= directory && (method !== 0 || size === packed));
    const path = bytes.subarray(at + 46, nameEnd);
    check(sameBytes(path, bytes.subarray(local + 30, local + 30 + nameSize)));
    verifyExtras(nameEnd, extraEnd);
    verifyExtras(local + 30 + nameSize, offset);

    const descriptor = (flags & 8) !== 0;
    for (const [k, value] of [sum, packed, size].entries()) {
      const field = u32(local + 14 + k * 4);
      check(field === value || (descriptor && field === 0));
    }
    if (descriptor) {
      if (u32(finish) === 0x08074b50) finish += 4;
      check(finish + 12 <= directory && u32(finish) === sum &&
        u32(finish + 4) === packed && u32(finish + 8) === size);
      finish += 12;
    }
    check((flags & 0x800) || path.every(byte => byte < 128), 'Неоднозначная кодировка имени части ZIP.');
    const name = utf8.decode(path);
    const isDir = name.endsWith('/');
    const key = partKey(isDir ? name.slice(0, -1) : name);
    check(key !== '__proto__' && !names.has(key), 'Повторяющееся или неоднозначное имя части ZIP.');
    names.add(key);
    check(!isDir || size === 0);
    total += size;
    check(size <= limits.entry && total <= limits.expanded, 'Слишком большой объём распакованных данных.');
    entries.push({ name, local, offset, finish, packed, size, method, sum });
    at = next;
  }
  check(at === end);
  let boundary = 0;
  for (const entry of [...entries].sort((a, b) => a.local - b.local)) {
    check(boundary === entry.local, 'Перекрывающиеся или скрытые данные ZIP.');
    boundary = entry.finish;
  }
  check(boundary === directory, 'Перед каталогом ZIP есть скрытые данные.');
  /** @type {Map<string, Uint8Array>} */
  const parts = new Map();
  for (const { name, offset, packed, size, method, sum } of entries) {
    const data = bytes.subarray(offset, offset + packed);
    const part = method === 8 ? inflateExact(data, size) : data.slice();
    check(crc32(part) === sum, 'Контрольная сумма CRC части ZIP не совпадает.');
    parts.set(name, part);
  }
  return parts;
}

/** @param {Uint8Array | ArrayBuffer} input */
export function unpack(input) {
  check(input instanceof Uint8Array || input instanceof ArrayBuffer, 'Ожидаются байты DOCX.');
  check(input.byteLength <= limits.archive, 'Файл DOCX превышает 50 МиБ.');
  // A Buffer.slice() may alias the caller's memory. Always work on a Uint8Array.
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input)
    : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  try {
    return readArchive(bytes);
  } catch (error) {
    if (error instanceof Error && /^[А-ЯЁ]/u.test(error.message)) throw error;
    throw new Error('Повреждены данные ZIP или кодировка имён частей.');
  }
}

/**
 * Reopen through the full reader before handing bytes to the caller.
 * @param {ReadonlyMap<string, Uint8Array>} parts
 * @param {typeof writeZip} [write]
 */
export function packVerified(parts, write = writeZip) {
  // Keep the comparison bytes independent even if a writer edits a buffer in place.
  const bytes = write(new Map(Array.from(parts, ([name, data]) => [name, new Uint8Array(data)])));
  const checked = unpack(bytes);
  check(checked.size === parts.size, 'При упаковке изменился состав DOCX.');
  for (const [name, expected] of parts) {
    const actual = checked.get(name);
    check(actual && sameBytes(expected, actual), 'Не удалось сверить части после упаковки DOCX.');
  }
  return { bytes, checked };
}

/** @param {ReadonlyMap<string, Uint8Array>} parts */
export function pack(parts) {
  return packVerified(parts).bytes;
}
