import { formatLetters } from './alphabet.js';
import { defaultPosition, empty } from './tree.js';
import { asciiSigns, checkDelimiter, functions, isBinaryMod, isPrime, keyboardWords, marks, reverse, signs, styles, withLimits } from './notation.js';

const names = reverse(new Map([...asciiSigns, ...signs]));
const markNames = reverse(marks), variantNames = reverse(styles);
const operators = /^[+−\-±∓=<>≤≥≠≈≡∼≃∝∈∉⊂⊃⊆⊇→←↔⇒⇐⇔,;:⋅×÷*∧∨∪∩]$/u;
const isOperator = node => node.type === 'symbol' && node.kind === 'operator' && operators.test(node.value);
const wordLimit = Math.max(...Array.from(keyboardWords, word => word.length));
const fractionMark = { bar: '/', noBar: '¦', skw: '⁄', lin: '∕' };
const needsGroup = node => node.type === 'symbol' && (
  node.kind === 'identifier' && Array.from(node.value).length > 1 || node.value.includes(',')
);
const codes = new Set([...asciiSigns.keys()].filter(name => name.length > 1 && !/[a-z]/i.test(name)));

// Два соседних знака модели не должны стать одной клавиатурной командой.
function combines(left, right) {
  if (!left || !right) return false;
  return codes.has(left.at(-1) + right[0]) || codes.has(left.slice(-2) + right[0])
    || codes.has(left.at(-1) + right.slice(0, 2));
}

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
    if (needsGroup(node)) return group(value);
    if (node.type === 'symbol' && node.kind !== 'operator' || node.type === 'root') return value;
    if (node.type === 'text' && value.startsWith('"')) return value;
    return group(value);
  }
  const bounds = node => (node.sub ? '_' + arg(node.sub) : '') + (node.sup ? '^' + arg(node.sup) : '');
  function sequence(items, insideFence = false) {
    let output = '', prev, last = '', suffix = '';
    for (const [index, item] of items.entries()) {
      let current;
      if (isBinaryMod(item) && prev && items[index + 1] && !isOperator(prev)) current = 'mod';
      else if (index && item.type === 'symbol' && isPrime(item.value)) current = invisible(sign(item.value));
      else if (insideFence && item.type === 'symbol' && item.kind === 'operator' && ['|', '∣'].includes(item.value)) {
        current = ascii ? '\\middle|' : '∣';
      } else current = write(item);
      const boundary = prev && !isOperator(prev) && !isOperator(item);
      const prefix = current.match(/^[a-zA-Z]+/)?.[0] ?? '';
      // Word продолжает индекс и тело оператора до следующего пробела или знака.
      // Пробел также не даёт имени функции слиться с соседним множителем.
      const separate = isBinaryMod(item) || isBinaryMod(prev)
        || combines(last, current) || last.endsWith('"') && current.startsWith('"')
        || suffix && prefix && (ascii || keyboardWords.has(suffix + prefix))
        || boundary && (['script', 'fraction', 'nary', 'function'].includes(prev.type)
          || ['fraction', 'nary', 'function'].includes(item.type));
      if (output && separate) output += ' ';
      output += current;
      suffix = prefix === current ? ((separate ? '' : suffix) + current).slice(-wordLimit)
        : current.slice(-wordLimit).match(/[a-zA-Z]+$/)?.[0] ?? '';
      last = current;
      prev = item;
    }
    return output;
  }
  function functionName(node) {
    if (node.type === 'script') {
      const automatic = node.base.type === 'symbol' && withLimits.has(node.base.value) ? 'limits' : 'side';
      if (automatic !== node.position) warn('Положение индексов функции может измениться при переносе.');
      return functionName(node.base) + bounds(node);
    }
    if (node.type === 'style' && node.variant === 'normal' && !node.color) return functionName(node.body);
    if (node.type === 'symbol' && node.kind === 'identifier') {
      if (ascii && node.value === 'mod') return '\\mod';
      if (functions.has(node.value)) return node.value;
      warn('Пользовательская функция записана через \\operatorname. Проверьте её поддержку при вставке.');
      return '\\operatorname{' + node.value.replace(/[{}\\]/g, c => '\\' + c) + '}';
    }
    return write(node);
  }
  function explicitArgument(body) {
    const value = write(body);
    return body.type === 'symbol' && !needsGroup(body) ? value : invisible(value);
  }
  function write(node) {
    switch (node.type) {
      case 'row': return sequence(node.children);
      case 'symbol':
        if (isBinaryMod(node)) return '\\bmod';
        if (node.kind === 'identifier' && keyboardWords.has(node.value)) return Array.from(node.value).join(' ');
        return sign(node.value);
      case 'text': {
        if (ascii && /[^\x20-\x7e]/.test(node.value)) warn('В тексте клавиатурной записи сохранены исходные символы Unicode.');
        return '"' + node.value.replaceAll('"', '""') + '"';
      }
      case 'fraction': {
        if (ascii && node.bar !== 'bar') warn('В клавиатурной записи использована обычная дробь.');
        return arg(node.numerator) + (ascii ? '/' : fractionMark[node.bar]) + arg(node.denominator);
      }
      case 'root': {
        const raw = write(node.body);
        const value = !ascii && raw.includes('&') ? invisible(raw) : raw;
        if (!node.degree) return (ascii ? 'sqrt' : '√') + group(value);
        const index = write(node.degree);
        const degree = (ascii ? /[,&]/ : /&/).test(index) ? invisible(index) : index;
        return (ascii ? 'root' : '√') + group(degree + (ascii ? ',' : '&') + value);
      }
      case 'script': {
        if (node.position === 'pre') {
          warn('Левый индекс записан через пустую группу. Проверьте его положение в редакторе.');
          return invisible('') + bounds(node) + invisible(write(node.base));
        }
        if (node.position === 'limits') warn('Подпись над или под выражением передана как индекс.');
        const base = write(node.base);
        const simple = !needsGroup(node.base) && ['symbol', 'fence', 'root', 'accent'].includes(node.base.type);
        if (!node.sub && node.sup?.type === 'symbol' && node.sup.value === '″' && node.position === 'side') {
          return (simple ? base : invisible(base)) + (ascii ? "''" : '″');
        }
        return (simple ? base : invisible(base)) + bounds(node);
      }
      case 'nary': {
        if (!node.operator) warn('Пустой знак оператора нельзя однозначно записать в линейной форме.');
        if (defaultPosition(node.operator) !== node.position) warn('Положение пределов оператора может измениться.');
        const name = (node.operator ? sign(node.operator) : invisible('')) + bounds(node);
        if (empty(node.body)) return name;
        if (ascii) return name + ' ' + explicitArgument(node.body);
        return name + '▒' + invisible(write(node.body));
      }
      case 'function': {
        const name = functionName(node.name);
        if (empty(node.body)) return name;
        if (ascii && node.body.type === 'fence') return name + write(node.body);
        if (!ascii) return name + '⁡' + explicitArgument(node.body);
        return name + ' ' + explicitArgument(node.body);
      }
      case 'fence': {
        checkDelimiter(node.left);
        checkDelimiter(node.right);
        const contents = sequence(node.body.type === 'row' ? node.body.children : [node.body], true);
        if (!node.left || !node.right) {
          warn('Для односторонней скобки использованы команды \\left и \\right.');
          const delim = c => c === '{' || c === '}' ? '\\' + c : c || '.';
          return '\\left' + delim(node.left) + contents + '\\right' + delim(node.right);
        }
        const left = ascii && node.left === '{' ? '\\{' : node.left;
        const right = ascii && node.right === '}' ? '\\}' : node.right;
        return left + contents + right;
      }
      case 'matrix': {
        if (node.aligned) warn('В линейной записи блок преобразований передан матрицей. Точки выравнивания не сохраняются.');
        const prefix = node.layout === 'equations' && !node.aligned ? ascii ? 'gathered' : '█' : ascii ? 'matrix' : '■';
        const cell = item => {
          const value = write(item);
          return (ascii ? /[,;&@]/ : /[;&@]/).test(value) ? invisible(value) : value;
        };
        const cells = node.rows.map(r => r.map(cell).join(ascii ? ',' : '&'));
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
