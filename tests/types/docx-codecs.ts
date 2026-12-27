import { parseRoot, serialize } from '../../src/core/xml-dom.js';
import { packVerified, unpack } from '../../src/docx/archive.js';

const parts: Map<string, Uint8Array> = unpack(new ArrayBuffer(16));
const { bytes, checked } = packVerified(parts);
unpack(bytes);
packVerified(checked);
const text: string = serialize(parseRoot('<a/>', 'XML'));

// @ts-expect-error Части передают байтами, включая исходную разметку.
packVerified(new Map([['word/document.xml', text]]));
// @ts-expect-error Упаковщик должен синхронно возвращать байты.
packVerified(parts, async () => bytes);
// @ts-expect-error Сериализатор принимает элемент.
serialize(text);
