// The generated bundle contains the binary only for the isolated Wasm experiment.
const started = performance.now();
const engine = WASM_BYTES ? 'wasm' : 'js';
let native, encoder, calls = 0, bytes = 0, scanMs = 0;
if (WASM_BYTES) {
  const binary = Uint8Array.from(atob(WASM_BYTES), c => c.charCodeAt(0));
  native = new WebAssembly.Instance(new WebAssembly.Module(binary), {}).exports;
  encoder = new TextEncoder();
}
const loadMs = performance.now() - started;
const failures = [
  '',
  'Некорректная разметка XML.',
  'Поддерживается только XML в кодировке UTF-8.',
  'DTD и объявления сущностей XML запрещены.',
  'Слишком много атрибутов XML.',
  'Слишком много элементов XML или слишком глубокая вложенность.',
];

export function indexReport() {
  return { engine, calls, bytes, loadMs, scanMs, heapBytes: native?.memory.buffer.byteLength ?? 0 };
}

export function measured(text, budget, limits, original) {
  const t = performance.now();
  calls++;
  try {
    if (!native) return original(text, budget);
    // TextEncoder replaces unpaired surrogates. Reject them before crossing the boundary.
    if (!text.isWellFormed()) throw Error(failures[1]);
    const input = encoder.encode(text);
    const ptr = native.reserve(input.length);
    if (!ptr) throw Error('Cannot reserve Wasm input');
    new Uint8Array(native.memory.buffer, ptr, input.length).set(input);
    bytes += input.length;
    const count = native.scan(input.length, limits.elements - budget.count, limits.depth);
    if (count < 1) throw Error(failures[-count] || 'Invalid Wasm result');
    if (count > limits.elements - budget.count) throw Error('Invalid element budget');
    const data = new Uint32Array(native.memory.buffer, native.spans(), count * 6);
    bytes += data.byteLength;
    const tags = [];
    for (let i = 0; i < data.length; i += 6) {
      const start = data[i], openEnd = data[i + 1], contentEnd = data[i + 2], end = data[i + 3];
      const attributes = data[i + 4], length = data[i + 5];
      if (!(start + 1 + length < openEnd && openEnd <= contentEnd && contentEnd <= end && end <= text.length)) {
        throw Error('Invalid XML offsets');
      }
      tags.push({ name: text.slice(start + 1, start + 1 + length), attributes, start, openEnd, contentEnd, end });
    }
    budget.count += count;
    return tags;
  } finally {
    scanMs += performance.now() - t;
  }
}
