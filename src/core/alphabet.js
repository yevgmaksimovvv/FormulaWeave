// Математические алфавиты Unicode разорваны в местах, где символы уже были
// закодированы отдельно. По одной таблице восстанавливаем и букву, и начертание.
const letterBase = new Map([
  ['bold', 0x1d400], ['italic', 0x1d434], ['bold-italic', 0x1d468],
  ['script', 0x1d49c], ['bold-script', 0x1d4d0], ['fraktur', 0x1d504],
  ['double-struck', 0x1d538], ['bold-fraktur', 0x1d56c], ['sans-serif', 0x1d5a0],
  ['bold-sans-serif', 0x1d5d4], ['sans-serif-italic', 0x1d608],
  ['sans-serif-bold-italic', 0x1d63c], ['monospace', 0x1d670],
]);
const legacy = new Map([
  ['italic', 'hℎ'], ['script', 'BℬEℰFℱHℋIℐLℒMℳRℛeℯgℊoℴ'],
  ['fraktur', 'CℭHℌIℑRℜZℨ'], ['double-struck', 'CℂHℍNℕPℙQℚRℝZℤ'],
]);
function mathLetter(value, variant) {
  const special = legacy.get(variant) ?? '';
  const position = special.indexOf(value);
  if (position >= 0) return special[position + 1];
  const base = letterBase.get(variant);
  return String.fromCodePoint(base + value.charCodeAt(0) - (value >= 'a' ? 71 : 65));
}

const lookup = new Map();
for (const variant of letterBase.keys()) {
  for (const value of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz') {
    lookup.set(mathLetter(value, variant), { value, variant });
  }
}
export const readLetter = glyph => lookup.get(glyph);
export function formatLetters(value, variant) {
  if (!letterBase.has(variant) || !/^[a-zA-Z]+$/.test(value)) return null;
  return Array.from(value, c => mathLetter(c, variant)).join('');
}
