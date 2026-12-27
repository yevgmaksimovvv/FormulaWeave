import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { openDocx } from '../../src/docx/index.js';
import { limits, pack, unpack } from '../../src/docx/archive.js';
import { readPackage } from '../../src/docx/package.js';
import { decodeXml, parseXml, serialize } from '../../src/docx/xml.js';
import { basic, links, main, modify, sample, types } from './fixtures.js';

function directory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  const central = view.getUint32(end + 16, true);
  const local = view.getUint32(central + 42, true);
  return { view, end, central, local };
}

const payload = strToU8('Неизменяемое содержимое. '.repeat(4000));
const archived = () => zipSync({ 'item.bin': payload });

test('проверяются оба заголовка, флаг шифрования, CRC, границы и объём распаковки', () => {
  for (const [offset, value] of [[6, 1], [8, 0], [14, 17], [18, 30], [22, 42], [26, 0], [30, 65]]) {
    const input = archived();
    input[offset] = value;
    assert.throws(() => unpack(input), offset === 6 ? /Зашифрованные/ : /расходятся заголовки/);
  }
  for (const size of [0, 1, payload.length - 1, payload.length + 1, limits.entry + 1]) {
    const input = archived();
    const { view, local, central } = directory(input);
    view.setUint32(local + 22, size, true);
    view.setUint32(central + 24, size, true);
    assert.throws(() => unpack(input), /размер|объём/);
  }
  const input = archived();
  const { view, local, central, end } = directory(input);
  view.setUint32(local + 14, 0, true);
  view.setUint32(central + 16, 0, true);
  assert.throws(() => unpack(input), /CRC/);
  view.setUint16(end + 8, limits.files + 1, true);
  view.setUint16(end + 10, limits.files + 1, true);
  assert.throws(() => unpack(input), /количество/);
  assert.throws(() => unpack(archived().slice(0, -1)), /каталог/);
});

function addBeforeDirectory(input, count) {
  const { central } = directory(input);
  const result = new Uint8Array(input.length + count);
  result.set(input.subarray(0, central));
  result.set(input.subarray(central), central + count);
  new DataView(result.buffer).setUint32(result.length - 6, central + count, true);
  return result;
}

test('корректный дескриптор размера разрешён, повреждённый или скрытый хвост отклонён', () => {
  const input = addBeforeDirectory(archived(), 16);
  const { view, central } = directory(input);
  view.setUint16(6, 8, true);
  view.setUint16(central + 8, 8, true);
  view.setUint32(central - 16, 0x08074b50, true);
  input.set(input.slice(14, 26), central - 12);
  input.fill(0, 14, 26);
  assert.deepEqual(unpack(input).get('item.bin'), payload);
  input[central - 1] ^= 1;
  assert.throws(() => unpack(input), /расходятся заголовки/);
  const tail = addBeforeDirectory(archived(), 1);
  assert.throws(() => unpack(tail), /скрытые/);
  const next = directory(tail);
  const size = next.view.getUint32(18, true);
  next.view.setUint32(18, size + 1, true);
  next.view.setUint32(next.central + 20, size + 1, true);
  assert.throws(() => unpack(tail), /лишние/);
});

test('подмена имени, неоднозначные дубликаты и выход за пределы пакета отклоняются', () => {
  for (const name of ['../test', 'word/../test', 'word/%2e%2e/test', '/absolute', 'folder\\item',
    'volume:label', 'package//part', 'x%2fy', 'name.']) {
    assert.throws(() => unpack(zipSync({ [name]: payload })), /путь в DOCX|имя части DOCX/);
  }
  for (const second of ['WORD/document.xml', 'word/%64ocument.xml']) {
    assert.throws(() => unpack(zipSync({ [main]: payload, [second]: payload })), /неоднозначное/);
  }
});

test('повреждённые или неоднозначные внутренние связи и типы', () => {
  const source = sample();
  const root = '_rels/.rels';
  const corrupt = [
    modify(source, root, s => s.replace('/word/document.xml', '../word/document.xml')),
    modify(source, root, s => s.replace('/word/document.xml', '/word/empty.xml')),
    modify(source, root, s => s.replace('/word/document.xml', 'https://example.invalid/path')),
    modify(source, root, s => s.replace(/<Relationship [^>]+\/>/, '$&$&')),
    modify(source, types, s => s.replace(/<Override [^>]+\/>/, '$&$&')),
    modify(source, types, s => s.replace('document.main+xml', 'other+xml')),
    modify(source, links, s => s.replace('Relationships', 'Wrong')),
    modify(source, main, s => s.replaceAll('w:body', 'w:unknown')),
  ];
  for (const input of corrupt) assert.throws(() => openDocx(input));
});

test('DTD, невалидные сущности, небезопасные объявления и чрезмерная глубина XML', () => {
  const source = sample();
  for (const value of [
    '<!DOCTYPE w:document [<!ENTITY x "x">]>',
    '<!DOCTYPE w:document SYSTEM "https://example.invalid/test">',
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<other/>',
  ]) assert.throws(() => openDocx(modify(source, main, text => value + text)));
  for (const value of ['&bad;', '&', '&#0;', '&#xD800;', '&#x110000;', '\u0001', ']]>', '<x:y/>',
    '<broken>', '<node a="1" a="2"/>', '<n>'.repeat(101) + '</n>'.repeat(101)]) {
    assert.throws(() => openDocx(modify(source, main, text => text.replace('x+1', value))));
  }
  const parts = unzipSync(source);
  parts[main] = Uint8Array.of(0xff, 0xfe, 0x00);
  assert.throws(() => openDocx(zipSync(parts)), /UTF-8/);
  const malformed = sample(basic, { extra: { 'unknown.xml': strToU8('<!DOCTYPE other><other/>') } });
  assert.throws(() => openDocx(malformed), /DTD/);
});

test('большая несжимаемая часть проходит потоковое чтение без потери байтов', () => {
  let seed = 13471;
  const bytes = Uint8Array.from({ length: 1_000_000 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  });
  const doc = sample(basic, { extra: { 'data/body.bin': bytes } });
  assert.deepEqual(unzipSync(openDocx(doc).exportCopy())['data/body.bin'], bytes);
});

// One part, unchanged CRC and output size. Both headers and the directory
// location describe the replacement stream, including any extra bytes.
function replaceDeflate(bytes, stream) {
  const input = zipSync({ 'item.bin': bytes });
  const { central, view } = directory(input);
  const start = central - view.getUint32(18, true);
  const next = start + stream.length;
  const result = new Uint8Array(next + input.length - central);
  result.set(input.subarray(0, start));
  result.set(stream, start);
  result.set(input.subarray(central), next);
  const updated = new DataView(result.buffer);
  updated.setUint32(result.length - 6, next, true);
  updated.setUint32(18, stream.length, true);
  updated.setUint32(next + 20, stream.length, true);
  return result;
}

test('обрыв Deflate и второй поток до, на и после границы порции', () => {
  for (const length of [4095, 4096, 4097]) {
    const bytes = new Uint8Array(length - 5).fill(42);
    const stream = deflateRawSync(bytes, { level: 0 });
    assert.equal(stream.length, length);
    const read = data => unpack(replaceDeflate(bytes, data)).get('item.bin');
    assert.deepEqual(read(stream), bytes);
    assert.throws(() => read(stream.subarray(0, -1)), /Незавершённый поток/);
    assert.throws(() => read(Buffer.concat([stream, deflateRawSync('')])), /лишние данные/);
  }
  const bytes = payload.subarray(0, 256);
  const stored = storedBlock(bytes, true);
  for (let length = 1; length < 5; length++) {
    const short = stored.subarray(0, length);
    assert.throws(() => unpack(replaceDeflate(bytes, short)), /Незавершённый поток/);
  }
  const trailing = Buffer.concat([stored, Buffer.alloc(5)]);
  assert.throws(() => unpack(replaceDeflate(bytes, trailing)), /лишние данные/);
  const coded = deflateRawSync(payload);
  assert.throws(() => unpack(replaceDeflate(payload, coded.subarray(0, -1))), /Незавершённый поток/);
  assert.throws(() => unpack(replaceDeflate(payload, new Uint8Array())), /Незавершённый поток/);
});

function storedBlock(bytes, last) {
  const block = Buffer.alloc(5 + bytes.length);
  block[0] = last ? 1 : 0;
  block.writeUInt16LE(bytes.length, 1);
  block.writeUInt16LE(bytes.length ^ 0xffff, 3);
  block.set(bytes, 5);
  return block;
}

test('LEN и NLEN в каждом начальном несжатом блоке Deflate согласованы', () => {
  const tail = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (const length of [0, 1, 4090, 4091, 4092, 65534, 65535]) {
    const head = new Uint8Array(length);
    const first = storedBlock(head, false);
    const stream = Buffer.concat([first, storedBlock(tail, true)]);
    const expected = new Uint8Array([...head, ...tail]);
    const read = data => unpack(replaceDeflate(expected, data)).get('item.bin');
    assert.deepEqual(read(stream), expected);
    assert.deepEqual(inflateRawSync(stream), Buffer.from(expected));
    for (const at of [1, 2, 3, 4, first.length + 3, first.length + 4]) {
      const bad = Buffer.from(stream);
      bad[at] ^= 1;
      assert.throws(() => inflateRawSync(bad), { code: 'Z_DATA_ERROR' });
      assert.throws(() => read(bad), /LEN и NLEN/);
    }
  }
});

test('пропускаются биты выравнивания, данные блока и сжатое продолжение', () => {
  const head = Uint8Array.of(0, 0, 0, 0, 0);
  const first = storedBlock(head, false);
  first[0] |= 0xf8;
  const stream = Buffer.concat([first, deflateRawSync(payload)]);
  assert.notEqual(stream[first.length] & 6, 0);
  const bytes = new Uint8Array(inflateRawSync(stream));
  assert.deepEqual(unpack(replaceDeflate(bytes, stream)).get('item.bin'), bytes);
});

test('Store, смещение Buffer, пустой файл и имена после нормализации', () => {
  const stored = zipSync({ 'файл.bin': payload, 'empty.bin': new Uint8Array() }, { level: 0 });
  const view = Buffer.alloc(stored.length + 2).subarray(1, -1);
  view.set(stored);
  const parts = unpack(view);
  view.fill(0);
  assert.deepEqual(parts.get('файл.bin'), payload);
  assert.deepEqual(unpack(pack(parts).buffer), parts);
  const duplicate = zipSync({ 'é.xml': payload, 'e\u0301.xml': payload });
  assert.throws(() => unpack(duplicate), /неоднозначное имя/);
});

test('пределы XML проверяются до разбора и учитывают другие части', () => {
  const nested = n => '<n>'.repeat(n) + '</n>'.repeat(n);
  parseXml(nested(limits.depth));
  assert.throws(() => parseXml(nested(limits.depth + 1)), /глубокая вложенность/);
  const budget = { count: limits.elements - 2 };
  parseXml('<a><b/></a>', budget);
  assert.throws(() => parseXml('<c/>', budget), /много элементов/);
  assert.throws(() => decodeXml(new Uint8Array(limits.xml + 1)), /больше 12 МиБ/);
  assert.throws(() => parseXml('<!DOCTYPE a><a/>'), /DTD/);
  assert.throws(() => parseXml('<a xmlns:x="urn:t" xmlns:y="urn:t" x:b="1" y:b="2"/>'), /Некорректная разметка/);
  assert.throws(() => parseXml('<a key=unquoted/>'), /Некорректная разметка/);
});

test('зарезервированные префиксы и URI проверяются и в дополнительных XML-частях', () => {
  const xml = 'http://www.w3.org/XML/1998/namespace';
  const xmlns = 'http://www.w3.org/2000/xmlns/';
  const document = item => sample(basic, { extra: { 'custom/item.xml': strToU8(item) } });
  for (const declaration of [
    'xmlns:xmlns="urn:bad"', 'xmlns:xml="urn:bad"', 'xmlns:xml=""', 'xmlns:p=""',
    'xmlns:q="http://www.w3.org/XML/1998/&#110;amespace"',
    'xmlns:p="' + xml + '"', 'xmlns="' + xml + '"', 'xmlns:q="' + xmlns + '"', 'xmlns="' + xmlns + '"',
  ]) {
    const input = document('<root><x ' + declaration + '/></root>');
    assert.throws(() => openDocx(input), /Некорректная разметка XML/, declaration);
  }
  const item = '<root xmlns="urn:a" xml:space="preserve"><x xmlns="" xmlns:xml="' + xml + '" xml:space="default"/></root>';
  const copy = openDocx(document(item)).exportCopy();
  assert.deepEqual(unpack(copy).get('custom/item.xml'), strToU8(item));
});

test('позиции исходной строки и пространства имён сохраняются при разборе XML', () => {
  const text = '\ufeff<d xmlns:x="urn:t">\r\n<x:a b=">">&#x78;</x:a></d>';
  const { root, span } = parseXml(text);
  const child = root.children[0];
  const { start, end } = span(child);
  assert.equal(text.slice(start, end), '<x:a b=">">&#x78;</x:a>');
  const { root: reopened } = parseXml(serialize(child));
  assert.equal(reopened.namespaceURI, 'urn:t');
  assert.equal(reopened.textContent, 'x');
});

test('размеры архива, распакованных частей и всех XML ограничены отдельно', () => {
  assert.throws(() => unpack(new Uint8Array(limits.archive + 1)), /превышает 50 МиБ/);
  const bytes = zipSync({ a: payload, b: payload, c: payload });
  const { view, central } = directory(bytes);
  for (let at = central; at < bytes.length - 22; at += 46 + view.getUint16(at + 28, true)) {
    const local = view.getUint32(at + 42, true);
    view.setUint32(local + 22, limits.entry, true);
    view.setUint32(at + 24, limits.entry, true);
  }
  assert.throws(() => unpack(bytes), /объём распакованных данных/);

  const parts = unpack(sample());
  const xml = strToU8('<a>' + 'x'.repeat(Math.floor(limits.xmlTotal / 3)) + '</a>');
  for (const name of ['a.xml', 'b.xml', 'c.xml']) parts.set(name, xml);
  assert.throws(() => readPackage(parts), /Суммарный размер XML/);
});
