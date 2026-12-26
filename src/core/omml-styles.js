import { writeOMML } from './omml-output.js';

// Узкий случай повторного чтения собственного OMML. Запись переносит
// оформление с группы на m:r. Каждый лист должен попасть ровно на прежнее
// место и получить оба свойства с учётом внутренних переопределений.
function matches(source, restored, variant = null, color = null) {
  if (source == null || restored == null) return source == null && restored == null;
  if (source.type === 'style') {
    if (source.variant == null && source.color == null) return false;
    return matches(source.body, restored, source.variant ?? variant, source.color ?? color);
  }

  const styled = variant !== null || color !== null;
  if (source.type === 'symbol' || source.type === 'text') {
    if (styled) {
      if (!source.value || restored.type !== 'style' || restored.variant !== variant || restored.color !== color)
        return false;
      restored = restored.body;
    }
    return source.type === restored.type && source.value === restored.value &&
      (source.type !== 'symbol' || source.kind === restored.kind);
  }

  if (source.type !== restored.type) return false;
  const pair = (a, b) => matches(a, b, variant, color);
  const field = key => pair(source[key], restored[key]);
  const line = (a, b) => a.length === b.length && a.every((cell, i) => pair(cell, b[i]));
  switch (source.type) {
    case 'row':
      // В пустой строке нет m:r, который мог бы подтвердить её оформление.
      return (!styled || source.children.length > 0) && line(source.children, restored.children);
    case 'fraction':
      return source.bar === restored.bar && field('numerator') && field('denominator');
    case 'function':
      return field('name') && field('body');
    case 'script':
      return source.position === restored.position && field('base') && field('sub') && field('sup');
    case 'matrix':
      return source.layout === restored.layout && source.rows.length === restored.rows.length &&
        source.rows.every((row, i) => line(row, restored.rows[i]));
    // Эти знаки рисует сам контейнер. Оформление вложенных аргументов
    // можно проверить, но оно не подтверждает оформление самого знака.
    case 'root':
      return !styled && field('degree') && field('body');
    case 'nary':
      return !styled && source.operator === restored.operator && source.position === restored.position &&
        field('sub') && field('sup') && field('body');
    case 'fence':
      return !styled && source.left === restored.left && source.right === restored.right && field('body');
    case 'accent':
      return !styled && source.mark === restored.mark && source.position === restored.position && field('body');
    case 'enclosure':
      return !styled && source.notation === restored.notation && field('body');
    default:
      return false;
  }
}

// Оба дерева уже проверены checkTree. Повторный вывод не вызывает полный
// цикл сериализации и служит дополнительной проверкой стабильности XML.
export function sameOMMLRunStyles(source, restored, xml) {
  if (!matches(source, restored)) return false;
  let warning = false;
  const rewritten = writeOMML(restored, () => { warning = true; });
  return !warning && rewritten === xml;
}
