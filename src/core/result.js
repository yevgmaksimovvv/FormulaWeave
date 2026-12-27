// Способ правки относится к виду объекта. Сам вид ещё нужно установить
// в принимающем приложении. В частности, у картинки нет доступного исходника.
export const resultKinds = Object.freeze({
  equation: Object.freeze({ kind: 'native-equation', edit: 'in-place' }),
  object: Object.freeze({ kind: 'source-object', edit: 'reopen-source' }),
  text: Object.freeze({ kind: 'text', edit: 'edit-text' }),
  image: Object.freeze({ kind: 'image', edit: 'replace-image' }),
});

// Описание маршрута не содержит формулу, полномочия на запись или
// подтверждение вставки. Локальный повторный разбор не меняет receiver.
function prepared(route, format, expected, ...risks) {
  return Object.freeze({ route, format, expected, risks: Object.freeze(risks), receiver: null });
}

const { equation, object, text } = resultKinds;
const formats = ['latex', 'unicodemath', 'ascii', 'mathml', 'omml'];
const copies = new Map([
  ['word', prepared('word-copy', 'mathml', equation, 'plain-text', 'appearance')],
  ['docs', prepared('docs-copy', 'latex', equation, 'plain-text', 'argument-scope', 'matrix-grid', 'appearance')],
  ...formats.map(format => [format, prepared('text-copy', format, text, 'requires-import')]),
]);

export function copyOutcome(target) {
  const outcome = copies.get(target);
  if (!outcome) throw Error('Выберите назначение копирования формулы.');
  return outcome;
}

export function fileOutcome(format) {
  if (!formats.includes(format)) throw Error('Выберите формат файла формулы.');
  return prepared('source-file', format, text, 'requires-import');
}

export const templateOutcome = prepared('library-template', 'json', object, 'requires-source-editor');
export const wordOutcome = prepared('word-insert', 'omml', equation, 'normalization');
export const docxOutcome = prepared('word-docx', 'docx', equation, 'normalization');
export const writerOutcome = prepared('writer-docx', 'docx', equation, 'matrix-grid', 'appearance');
export const mathOutcome = prepared('math-import', 'mathml', equation, 'argument-scope', 'appearance');

// Описывает случай, когда доступна только картинка. Это не цель копирования.
export const imageOutcome = prepared('image-only', 'image', resultKinds.image, 'no-source', 'no-equation-structure');
