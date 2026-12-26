import { formatLetters } from './alphabet.js';
import { defaultPosition, empty } from './tree.js';
import { asciiSigns, functions, marks, reverse, signs, styles, withLimits } from './notation.js';

const names = reverse(new Map([...asciiSigns, ...signs]));
const markNames = reverse(marks), variantNames = reverse(styles);
const operators = /^[+−\-±∓=<>≤≥≠≈≡∼≃∝∈∉⊂⊃⊆⊇→←↔⇒⇐⇔,;:⋅×÷*∧∨∪∩]$/u;
const fractionMark = { bar: '/', noBar: '¦', skw: '⁄', lin: '∕' };

export function writeKeyboard(tree, ascii, warn) {
  function sign(value) {
    if (value === '/' || value === '^' || value === '_') return '\\' + value;
    if (!ascii) return value;
    if (value === '=' || value === ':') return value;
    if (value === '−') return '-';
    const name = names.get(value);
    if (name) return name;
    if (/[^\x20-\x7e]/.test(value)) warn('В клавиатурной записи остались символы Unicode без однозначной замены.');
    return value;
  }
  const group = value => '(' + value + ')';
  const invisible = value => ascii ? '{' + value + '}' : '〖' + value + '〗';
  function arg(node) {
    const value = write(node);
    if (node.type === 'symbol' && node.kind !== 'operator' || node.type === 'root') return value;
    if (node.type === 'text' && value.startsWith('"')) return value;
    return group(value);
  }
  const bounds = node => (node.sub ? '_' + arg(node.sub) : '') + (node.sup ? '^' + arg(node.sup) : '');
  function sequence(items) {
    let output = '', prev;
    for (const item of items) {
      const current = write(item);
      const boundary = prev && !operators.test(prev.value) && !operators.test(item.value);
      const separate = ascii && /[a-z]$/i.test(output) && /^[a-z]/i.test(current)
        || output.endsWith('"') && current.startsWith('"');
      if (output && (separate || boundary && (prev.type === 'fraction' || item.type === 'fraction'
        || prev.type === 'script' && prev.sup?.kind === 'number' && item.kind === 'number'))) output += ' ';
      output += current;
      prev = item;
    }
    return output;
  }
  function functionName(node) {
    if (node.type === 'script') {
      const automatic = withLimits.has(node.base.value) ? 'limits' : 'side';
      if (automatic !== node.position) warn('Положение индексов функции может измениться при переносе.');
      return functionName(node.base) + bounds(node);
    }
    if (node.type === 'style' && node.variant === 'normal' && !node.color) return functionName(node.body);
    if (node.kind === 'identifier' && !functions.has(node.value)) {
      warn('Пользовательская функция записана через \\operatorname. Проверьте её поддержку при вставке.');
      return '\\operatorname{' + node.value.replace(/[{}\\]/g, c => '\\' + c) + '}';
    }
    return write(node);
  }
  function explicitArgument(body) {
    const value = write(body);
    // Внешняя пара после знака применения задаёт границы аргумента.
    // У (x+y)^2 видимые скобки и показатель должны остаться внутри аргумента.
    return ['row', 'fence', 'fraction'].includes(body.type) || value.startsWith('(') ? group(value) : value;
  }
  function write(node) {
    switch (node.type) {
      case 'row': return sequence(node.children);
      case 'symbol': return sign(node.value);
      case 'text': {
        if (ascii && /[^\x20-\x7e]/.test(node.value)) warn('В тексте клавиатурной записи сохранены исходные символы Unicode.');
        return '"' + node.value.replaceAll('"', '""') + '"';
      }
      case 'fraction': {
        if (ascii && node.bar !== 'bar') warn('В клавиатурной записи использована обычная дробь.');
        return arg(node.numerator) + (ascii ? '/' : fractionMark[node.bar]) + arg(node.denominator);
      }
      case 'root': {
        const value = write(node.body);
        if (!node.degree) return (ascii ? 'sqrt' : '√') + group(value);
        return (ascii ? 'root' : '√') + group(write(node.degree) + (ascii ? ',' : '&') + value);
      }
      case 'script': {
        if (node.position === 'pre') {
          warn('Левый индекс записан через пустую группу. Проверьте его положение в редакторе.');
          return invisible('') + bounds(node) + invisible(write(node.base));
        }
        if (node.position === 'limits') warn('Подпись над или под выражением передана как индекс.');
        const base = write(node.base);
        return (['symbol', 'fence', 'root', 'accent'].includes(node.base.type) ? base : invisible(base)) + bounds(node);
      }
      case 'nary': {
        if (!node.operator) warn('Пустой знак оператора нельзя однозначно записать в линейной форме.');
        if (defaultPosition(node.operator) !== node.position) warn('Положение пределов оператора может измениться.');
        const name = (node.operator ? sign(node.operator) : invisible('')) + bounds(node);
        if (empty(node.body)) return name;
        if (ascii) return name + ' ' + (['row', 'fraction'].includes(node.body.type) ? invisible(write(node.body)) : write(node.body));
        return name + '▒' + explicitArgument(node.body);
      }
      case 'function': {
        const name = functionName(node.name);
        if (empty(node.body)) return name;
        if (node.body.type === 'fence') return name + write(node.body);
        if (!ascii) return name + '⁡' + explicitArgument(node.body);
        const value = write(node.body);
        return name + ' ' + (['row', 'fraction'].includes(node.body.type) ? invisible(value) : value);
      }
      case 'fence': {
        if (!node.left || !node.right) {
          warn('Для односторонней скобки использованы команды \\left и \\right.');
          const delim = c => c === '{' || c === '}' ? '\\' + c : c || '.';
          return '\\left' + delim(node.left) + write(node.body) + '\\right' + delim(node.right);
        }
        const left = node.left === '{' ? '\\{' : node.left;
        const right = node.right === '}' ? '\\}' : node.right;
        return left + write(node.body) + right;
      }
      case 'matrix': {
        const prefix = node.layout === 'equations' ? ascii ? 'gathered' : '█' : ascii ? 'matrix' : '■';
        const cells = node.rows.map(r => r.map(write).join(ascii ? ',' : '&'));
        return prefix + group(cells.join(ascii ? ';' : '@'));
      }
      case 'accent': {
        const value = write(node.body);
        if (ascii && markNames.has(node.mark)) return markNames.get(node.mark) + group(value);
        if (node.position === 'over' && /^\p{M}$/u.test(node.mark)) {
          return (node.body.type === 'symbol' ? value : invisible(value)) + node.mark;
        }
        if (markNames.has(node.mark)) {
          warn('Акцент записан командой. Проверьте её поддержку при вставке.');
          return '\\' + markNames.get(node.mark) + group(value);
        }
        warn('Нестандартный акцент заменён отдельным знаком.');
        return value + node.mark;
      }
      case 'style': {
        if (node.color) warn('Линейная запись не сохраняет цвет.');
        const value = write(node.body);
        if (!node.variant) return value;
        if (ascii && variantNames.has(node.variant)) return variantNames.get(node.variant) + group(value);
        if (!ascii && /^[a-zA-Z]+$/.test(value)) {
          if (node.variant === 'normal') return '"' + value + '"';
          const letters = formatLetters(value, node.variant);
          if (letters) return letters;
        }
        warn('Составное начертание не перенесено в линейную запись.');
        return value;
      }
      case 'enclosure': {
        const command = node.notation === 'box' ? 'boxed' : node.notation;
        if (!ascii) warn('Обрамление или скрытый фрагмент записан командой. Проверьте её поддержку при вставке.');
        return (ascii ? '' : '\\') + command + group(write(node.body));
      }
    }
  }
  return write(tree);
}
