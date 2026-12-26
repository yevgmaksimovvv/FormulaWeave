import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { openDocx } from '../../src/docx/index.js';
import { limits, unpack } from '../../src/docx/archive.js';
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
    assert.throws(() => unpack(input));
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
  assert.throws(() => unpack(input));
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
    assert.throws(() => unpack(zipSync({ [name]: payload })));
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
