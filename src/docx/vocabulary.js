export { roles, shapes } from './notation-groups.js';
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
