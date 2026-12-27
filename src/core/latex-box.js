/** @param {string} input */
export function unboxLatex(input) {
  for (const [open, close] of [['$$', '$$'], ['$', '$'], ['\\(', '\\)'], ['\\[', '\\]']]) {
    if (!input.startsWith(open)) continue;
    if (input.length < open.length + close.length || !input.endsWith(close)) {
      throw new Error('Не найден закрывающий разделитель LaTeX «' + close + '».');
    }
    const body = input.slice(open.length, -close.length);
    const expression = body.trim();
    if (!expression) throw new Error('Между разделителями нет формулы.');
    return { expression, offset: open.length + body.length - body.trimStart().length };
  }
  return { expression: input, offset: 0 };
}
