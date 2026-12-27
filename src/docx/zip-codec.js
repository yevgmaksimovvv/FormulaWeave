import { FlateErrorCode, Inflate, zipSync } from 'fflate';

// fflate 0.8.4 has no public count of bytes consumed. After push(), s.f
// marks the final block, s.l is cleared at its end, s.p counts used bits
// in the first pending byte. Only padding in that byte is permitted.
/**
 * @param {Inflate} stream
 * @param {boolean} last
 */
function finished(stream, last) {
  const { s, p } = /** @type {{s: {f?: number, l?: unknown, p: number}, p: Uint8Array}} */ (
    /** @type {unknown} */ (stream));
  if (!s.f || s.l) return false;
  if (!last || p.length !== Math.ceil(s.p / 8))
    throw new Error('В конце сжатой части ZIP есть лишние данные.');
  return true;
}

// fflate 0.8.4 ignores NLEN. Stored blocks end on byte boundaries, so
// their headers are directly reachable only up to the first coded block.
/** @param {Uint8Array} bytes */
function checkStoredPrefix(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  while (at < bytes.length && (bytes[at] & 6) === 0) {
    if (at + 5 > bytes.length) throw new Error('Незавершённый поток или неверный размер части ZIP.');
    const length = view.getUint16(at + 1, true);
    if ((length ^ view.getUint16(at + 3, true)) !== 0xffff)
      throw new Error('Не согласованы LEN и NLEN несжатого блока Deflate.');
    if (bytes[at] & 1) return;
    at += 5 + length;
  }
}

/**
 * @param {Uint8Array} compressed
 * @param {number} size Validated by the archive reader before allocation.
 */
export function inflateExact(compressed, size) {
  checkStoredPrefix(compressed);
  const result = new Uint8Array(size);
  let length = 0;
  const stream = new Inflate(chunk => {
    if (length + chunk.length > size) throw new Error('Распакованная часть ZIP больше заявленного размера.');
    result.set(chunk, length);
    length += chunk.length;
  });

  // A fixed output buffer alone could silently truncate an oversized part.
  const step = 4096;
  for (let i = 0; i < compressed.length; i += step) {
    const last = i + step >= compressed.length;
    try {
      stream.push(compressed.subarray(i, i + step), last);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === FlateErrorCode.UnexpectedEOF)
        throw new Error('Незавершённый поток или неверный размер части ZIP.');
      throw error;
    }
    if (finished(stream, last) && length === size) return result;
  }
  throw new Error('Незавершённый поток или неверный размер части ZIP.');
}

/** @param {ReadonlyMap<string, Uint8Array>} parts */
export function writeZip(parts) {
  /** @type {Record<string, Uint8Array>} */
  const files = Object.create(null);
  for (const [name, data] of parts) files[name] = data;
  return zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
}
