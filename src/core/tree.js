/** @import { EmptyRow, FormulaNode as Expr, NodeOf, Warn } from '../contracts/tree.js' */

export const limits = Object.freeze({
  source: 131072, nodes: 10000, depth: 48, xmlDepth: 128, cells: 4096,
});

// Отсутствующий аргумент обозначается null. Пустая ячейка или группа — row без детей.
/** @type {(children: Expr[]) => Expr} */
export const row = children => children.length === 1 ? children[0] : { type: 'row', children };
/** @param {Expr | null | undefined} node @returns {node is EmptyRow} */
export const empty = node => node?.type === 'row' && node.children.length === 0;
/** @type {(value: string) => NodeOf<'text'>} */
export const text = value => ({ type: 'text', value });
/**
 * @param {string} value
 * @param {NodeOf<'symbol'>['kind']} [kind]
 * @returns {NodeOf<'symbol'>}
 */
export function symbol(value, kind) {
  if (!kind) {
    if (/^\p{N}+([.,]\p{N}+)?$/u.test(value)) kind = 'number';
    else if (/^\p{L}[\p{L}\p{M}]*$/u.test(value)) kind = 'identifier';
    else kind = 'operator';
  }
  return { type: 'symbol', kind, value: value === '-' && kind === 'operator' ? '−' : value };
}

/** @type {(numerator: Expr, denominator: Expr, bar?: NodeOf<'fraction'>['bar']) => NodeOf<'fraction'>} */
export const fraction = (numerator, denominator, bar = 'bar') =>
  ({ type: 'fraction', numerator, denominator, bar });
/** @type {(body: Expr, degree?: Expr | null) => NodeOf<'root'>} */
export const root = (body, degree = null) => ({ type: 'root', body, degree });
/**
 * @param {Expr} base
 * @param {[Expr, Expr | null, NodeOf<'script'>['position']?] | [null, Expr, NodeOf<'script'>['position']?]} args
 * @returns {NodeOf<'script'>}
 */
export function script(base, ...args) {
  const [sub, sup, position = 'side'] = args;
  if (sub === null && sup === null) throw Error('Для индекса нужна хотя бы одна позиция.');
  const indices = sub === null ? { sub: null, sup } : { sub, sup };
  return { type: 'script', base, ...indices, position };
}
/** @type {(left: string, body: Expr, right: string) => NodeOf<'fence'>} */
export const fence = (left, body, right) => ({ type: 'fence', left, body, right });
/** @type {(body: Expr, mark: string, position?: NodeOf<'accent'>['position']) => NodeOf<'accent'>} */
export const accent = (body, mark, position = 'over') => ({ type: 'accent', body, mark, position });
/** @type {(body: Expr, variant?: string | null, color?: string | null) => NodeOf<'style'>} */
export const style = (body, variant = null, color = null) => ({ type: 'style', body, variant, color });
/** @type {(body: Expr, notation: NodeOf<'enclosure'>['notation']) => NodeOf<'enclosure'>} */
export const enclosure = (body, notation) => ({ type: 'enclosure', body, notation });
/** @type {(name: Expr, body: Expr) => NodeOf<'function'>} */
export const fn = (name, body) => ({ type: 'function', name, body });

/** @param {string} value */
export const isIntegral = value => /^[∫-∳⨋-⨜]$/u.test(value);
/** @param {string} value */
export const isNary = value => isIntegral(value) || /^[∑∏∐⋃⋂⋁⋀⨁⨂⨀⨄⨆]$/u.test(value);
/** @param {string} op */
export const defaultPosition = op => isIntegral(op) ? 'side' : 'limits';
/**
 * @type {(operator: string, sub: Expr | null, sup: Expr | null, body: Expr,
 *   position?: NodeOf<'nary'>['position']) => NodeOf<'nary'>}
 */
export const nary = (operator, sub, sup, body, position = defaultPosition(operator)) =>
  ({ type: 'nary', operator, sub, sup, body, position });

/**
 * @param {Expr[][]} rows
 * @param {Warn} warn
 * @param {NodeOf<'matrix'>['layout']} [layout]
 * @returns {NodeOf<'matrix'>}
 */
export function matrix(rows, warn, layout = 'matrix') {
  if (rows.some(r => r.length !== rows[0].length)) {
    warn('В строках матрицы разное число ячеек. Проверьте столбцы после переноса.');
  }
  return { type: 'matrix', rows, layout };
}

export const variants = new Set([
  'normal', 'bold', 'italic', 'bold-italic', 'double-struck', 'fraktur', 'bold-fraktur',
  'script', 'bold-script', 'sans-serif', 'bold-sans-serif', 'sans-serif-italic',
  'sans-serif-bold-italic', 'monospace',
]);

const colors = new Map(Object.entries({
  black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF',
  yellow: 'FFFF00', orange: 'FFA500', purple: '800080', pink: 'FFC0CB', brown: 'A52A2A',
  navy: '000080', gray: '808080', grey: '808080', magenta: 'FF00FF', cyan: '00FFFF',
  teal: '008080', maroon: '800000', olive: '808000', lime: '00FF00', silver: 'C0C0C0',
}));

/**
 * @param {string | null | undefined} input
 * @param {Warn} warn
 */
export function parseColor(input, warn) {
  if (!input) return null;
  let hex = colors.get(input.toLowerCase()) ?? input.replace(/^#/, '');
  if (/^[a-f0-9]{3}$/i.test(hex)) hex = hex.replace(/./g, '$&$&');
  if (/^[a-f0-9]{6}$/i.test(hex)) return '#' + hex.toUpperCase();
  warn('Цвет не распознан. Формула выведена без этого цвета.');
  return null;
}

export function diagnostics() {
  /** @type {Set<string>} */
  const unique = new Set();
  return {
    /** @param {string} message */
    warn(message) {
      unique.add(unique.size < 30 ? message : 'Остальные предупреждения скрыты. Сверьте результат с исходником.');
    },
    values: () => [...unique],
  };
}

/** @param {unknown} value */
export function checkString(value) {
  if (typeof value !== 'string') throw new Error('Для формулы нужна строка.');
  if (value.length > limits.source) throw new Error(`Слишком длинная формула. Предел — ${limits.source} знаков UTF-16.`);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value)) {
    throw new Error('В формуле есть недопустимый символ Unicode или управляющий код.');
  }
}

/**
 * @param {number} depth
 * @param {number} [max]
 */
export function checkDepth(depth, max = limits.depth) {
  if (depth > max) throw new Error(`Слишком много вложенных конструкций. Предел — ${max} уровней.`);
}

/** @param {unknown} test */
function requireValue(test) {
  if (!test) throw new Error('Некорректный узел дерева формулы. Проверьте тип, свойства и аргументы.');
}

// Служебные знаки форматирования сохраняются в исходнике, но сами
// по себе не заполняют аргумент. Учитываем содержимое невидимых групп.
/** @param {string} value */
export function hasVisibleText(value) {
  return /[^\p{White_Space}\p{Cf}]/u.test(value);
}

/** @param {Expr | null | undefined} node @returns {boolean} */
export function blank(node) {
  if (!node) return true;
  if (node.type === 'row') return node.children.every(blank);
  if (node.type === 'style') return blank(node.body);
  if (node.type === 'fence') return !hasVisibleText(node.left) && !hasVisibleText(node.right) && blank(node.body);
  return (node.type === 'text' || node.type === 'symbol') && !hasVisibleText(node.value);
}

// Сериализатор принимает в том числе JSON из редактора. Проверяем его до обхода,
// включая размеры повторно использованных поддеревьев и все значения атрибутов.
/**
 * @param {Expr} tree
 * @param {Warn} warn
 */
export function checkTree(tree, warn) {
  let count = 0, characters = 0, cells = 0;
  /** @param {string} value */
  function string(value) {
    checkString(value);
    characters += value.length;
    if (characters > limits.source) throw new Error('Слишком много текста в дереве формулы.');
  }
  /**
   * @param {Expr} node
   * @param {number} depth
   */
  function visit(node, depth) {
    checkDepth(depth);
    if (++count > limits.nodes) throw new Error('Слишком много элементов в формуле.');
    requireValue(node && typeof node === 'object' && !Array.isArray(node) && !('version' in node));
    /** @param {Expr} x */
    const child = x => visit(x, depth + 1);
    /** @param {Expr | null} x */
    const maybe = x => { if (x !== null) child(x); };
    switch (node.type) {
      case 'row':
        requireValue(Array.isArray(node.children));
        for (const item of node.children) child(item);
        break;
      case 'symbol':
        requireValue(['identifier', 'number', 'operator'].includes(node.kind));
        string(node.value);
        break;
      case 'text': string(node.value); break;
      case 'fraction':
        requireValue(['bar', 'skw', 'lin', 'noBar'].includes(node.bar));
        child(node.numerator);
        child(node.denominator);
        if (blank(node.numerator)) warn('В дроби не заполнен числитель.');
        if (blank(node.denominator)) warn('В дроби не заполнен знаменатель.');
        break;
      case 'root':
        child(node.body);
        maybe(node.degree);
        if (blank(node.body)) warn('Не заполнено подкоренное выражение.');
        if (node.degree && blank(node.degree)) warn('Не заполнен показатель корня.');
        break;
      case 'script':
        requireValue(['side', 'limits', 'pre'].includes(node.position) && (node.sub || node.sup));
        child(node.base);
        maybe(node.sub);
        maybe(node.sup);
        break;
      case 'nary':
        requireValue(['side', 'limits'].includes(node.position));
        string(node.operator);
        child(node.body);
        maybe(node.sub);
        maybe(node.sup);
        break;
      case 'function':
        child(node.name);
        child(node.body);
        break;
      case 'fence':
        string(node.left);
        string(node.right);
        child(node.body);
        break;
      case 'accent':
        string(node.mark);
        requireValue(['over', 'under'].includes(node.position));
        child(node.body);
        break;
      case 'matrix':
        requireValue(['matrix', 'equations'].includes(node.layout) && Array.isArray(node.rows) && node.rows.length);
        requireValue(node.aligned === undefined || node.aligned === true && node.layout === 'equations');
        for (const [index, line] of node.rows.entries()) {
          requireValue(Array.isArray(line) && line.length && (node.layout === 'matrix' || line.length === (node.aligned ? 2 : 1)));
          cells += line.length;
          if (cells > limits.cells) throw new Error('Слишком много ячеек матрицы.');
          for (const cell of line) child(cell);
          if (node.layout === 'equations' && line.every(blank)) {
            warn(`Не заполнена строка ${index + 1} многострочного выражения.`);
          }
        }
        break;
      case 'style':
        requireValue(node.variant === null || variants.has(node.variant));
        if (node.color !== null) {
          string(node.color);
          requireValue(/^#[0-9A-Fa-f]{6}$/.test(node.color));
        }
        child(node.body);
        break;
      case 'enclosure':
        requireValue(['box', 'cancel', 'phantom'].includes(node.notation));
        child(node.body);
        break;
      default: throw new Error('Неизвестный тип узла дерева формулы.');
    }
  }
  visit(tree, 1);
}
