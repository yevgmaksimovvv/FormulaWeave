export const roles = {
  numerator: 'Числитель', denominator: 'Знаменатель', base: 'Основание', subscript: 'Нижний индекс',
  superscript: 'Верхний индекс', degree: 'Степень корня', radicand: 'Под корнем', lowerLimit: 'Нижний предел',
  upperLimit: 'Верхний предел', functionName: 'Имя функции', argument: 'Аргумент', inside: 'В скобках',
  cell: 'Ячейка матрицы', line: 'Строка системы', body: 'Выражение', formula: 'Верхний уровень',
};
export const shapes = {
  fraction: 'Дробь', root: 'Корень', script: 'Индекс или степень', limit: 'Предел', nary: 'Сумма или интеграл',
  function: 'Функция', matrix: 'Матрица', equations: 'Система', fence: 'Скобки', accent: 'Надстрочный знак',
  enclosure: 'Обрамление', phantom: 'Скрытый фрагмент',
};
export const kinds = { formula: 'Формулы', field: 'Поля Word', ole: 'Объекты OLE', picture: 'Рисунки' };
export const places = {
  main: 'Основной текст', table: 'Таблица', textbox: 'Надпись', header: 'Верхний колонтитул',
  footer: 'Нижний колонтитул', footnote: 'Сноска', endnote: 'Концевая сноска', comment: 'Примечание',
};
const plural = new Intl.PluralRules('ru');
export function count(n, one, few, many) {
  return n + ' ' + ({ one, few, many })[plural.select(n)];
}
export const formulaCount = n => count(n, 'формула', 'формулы', 'формул');
export const editCount = n => count(n, 'замену', 'замены', 'замен');
