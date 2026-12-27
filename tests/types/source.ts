import type { SourceRange, SourceSnapshot } from '../../src/contracts/source.js';
import { parseLatexSource } from '../../src/core/source.js';

const current: SourceSnapshot = parseLatexSource('𝑥^2');
if (current.tree?.type === 'script' && current.tree.sup) {
  const range = current.rangeOf(current.tree.sup, 'utf8');
  if (range) {
    const edit = current.replaceExponent(range, '2', '12');
    if (edit.ok) edit.undo(edit.snapshot);
    // @ts-expect-error Правка с отказом не возвращает новый снимок.
    else edit.snapshot;
    // @ts-expect-error Новое содержимое должно быть строкой.
    current.replaceExponent(range, '2', 12);
  }
  // @ts-expect-error Смещение по кодовым точкам здесь не используется.
  current.rangeOf(current.tree, 'codepoint');
}
// @ts-expect-error Без версии координаты применять нельзя.
const unsafe: SourceRange = { nodeId: 1, unit: 'utf16', start: 3, end: 4 };
// @ts-expect-error Исходная запись неизменяема.
current.source = '𝑥^3';
