import { defaultPosition, empty } from './tree.js';
import {
  checkDelimiter, delimiters, environments, functions, isBinaryMod, isPrime, marks, reverse, signs, spaces, styles, withLimits,
} from './notation.js';

const signNames = reverse(signs), markNames = reverse(marks), styleNames = reverse(styles);
const delimNames = reverse(delimiters), spaceNames = reverse(spaces);
const delim = value => {
  checkDelimiter(value);
  if (!value) return '.';
  if ('()[]|'.includes(value)) return value;
  if (value === '{' || value === '}') return '\\' + value;
  if (value === '↑' || value === '↓') return '\\' + signNames.get(value);
  if (value === '∣') return '\\vert';
  return delimNames.has(value) ? '\\' + delimNames.get(value) : value;
};
const escapeText = value => value.replace(/[\\{}%$&_#^~]/g, c => {
  if (c === '\\') return '\\textbackslash{}';
  if (c === '^') return '\\textasciicircum{}';
  if (c === '~') return '\\textasciitilde{}';
  return '\\' + c;
});
const compound = node => node.type === 'symbol' && Array.from(node.value).length > 1;
function join(parts) {
  let word = false, output = '', binaryMod = false;
  for (const part of parts) {
    if (!part) continue;
    if (binaryMod || word && /^[A-Za-z]/.test(part)) output += ' ';
    output += part;
    word = /\\[A-Za-z]+$/.test(part);
    binaryMod = part === '\\bmod';
  }
  return output;
}
function sign(value) {
  if (value === '−') return '-';
  if (signNames.has(value)) return '\\' + signNames.get(value);
  return value.replace(/[\\{}%$&_#^~]/g, c => c === '\\' ? '\\backslash{}' : '\\' + c);
}

export function writeLatex(tree, warn, mathlive) {
  const braced = item => '{' + write(item) + '}';
  function member(item, index) {
    // XML может задавать отдельный символ штриха вместо верхнего индекса.
    return index > 0 && item.type === 'symbol' && isPrime(item.value) ? braced(item) : write(item);
  }
  function bound(item) {
    if (item.type === 'matrix' && item.layout === 'equations' && !item.aligned) {
      if (!mathlive) return '{\\substack{' + rowsOf(item) + '}}';
      warn('В MathLive могут отличаться размер многострочного индекса и расстояние между строками.');
    }
    return braced(item);
  }
  const bounds = node => (node.sub ? '_' + bound(node.sub) : '') + (node.sup ? '^' + bound(node.sup) : '');
  function argument(node) {
    return empty(node) ? '' : node.type === 'row' || compound(node) ? braced(node) : write(node);
  }
  function rowsOf(node) {
    return node.rows.map(r => {
      const parts = r.map(write);
      if (node.aligned) {
        if (/^(?:\*|\[|\\left\[)/.test(parts[0])) parts[0] = '{' + parts[0] + '}';
        return parts.join('&');
      }
      const line = parts.join('&');
      if (node.layout !== 'equations') {
        // A trailing row separator on its own does not create another row.
        return !mathlive && r.length===1 && empty(r[0]) ? '{}' : line;
      }
      // Явная пустая группа отличает пустую строку от завершающего переноса.
      // Звёздочка и квадратная скобка после \\ могут быть параметрами переноса.
      if (!line || line.startsWith('*') || line.startsWith('[') || line.startsWith('\\left[')) {
        return '{' + line + '}';
      }
      return line;
    }).join('\\\\');
  }
  function matrix(node, name) {
    return `\\begin{${name}}${rowsOf(node)}\\end{${name}}`;
  }
  function functionName(node) {
    if (node.type === 'symbol' && functions.has(node.value)) return '\\' + node.value;
    if (node.type === 'symbol' || node.type === 'text') return `\\operatorname{${escapeText(node.value)}}`;
    if (node.type === 'style' && node.variant === 'normal' && !node.color) return functionName(node.body);
    if (node.type === 'script') {
      const expected = node.base.type === 'symbol' && withLimits.has(node.base.value) ? 'limits' : 'side';
      const position = expected === node.position ? '' : node.position === 'limits' ? '\\limits' : '\\nolimits';
      return functionName(node.base) + position + bounds(node);
    }
    warn('Составное имя функции передано в LaTeX с исходным начертанием. Проверьте интервалы.');
    return write(node);
  }
  function write(node) {
    switch (node.type) {
      case 'row': return join(node.children.map(member));
      case 'symbol': {
        if (isBinaryMod(node)) return '\\bmod';
        if (node.kind === 'identifier' && node.value === 'mod') return '{mod}';
        if (node.value === '°') return mathlive ? '\\degree' : '°';
        if (node.value === '″' && mathlive) return '\\doubleprime';
        if (node.kind === 'identifier' && functions.has(node.value)) return '\\' + node.value;
        if (/^[()[\]{}]$/.test(node.value)) warn('В LaTeX обычные скобки из текстового фрагмента могут стать группой.');
        return sign(node.value);
      }
      case 'text': {
        if (spaceNames.has(node.value)) return '\\' + spaceNames.get(node.value);
        return `\\text{${escapeText(node.value)}}`;
      }
      case 'fraction': {
        if (['lin', 'skw'].includes(node.bar)) warn('В LaTeX косая дробь заменена горизонтальной.');
        const command = node.bar === 'noBar' ? '\\genfrac{}{}{0pt}{}' : '\\frac';
        return command + braced(node.numerator) + braced(node.denominator);
      }
      case 'root': return '\\sqrt' + (node.degree ? '[' + write(node.degree) + ']' : '') + braced(node.body);
      case 'script': {
        if (node.position === 'pre') return '{}' + bounds(node) + braced(node.base);
        if (node.position === 'limits') {
          if (node.base.type === 'accent' && ['⏞', '⏟'].includes(node.base.mark)) return write(node.base) + bounds(node);
          let content = write(node.base);
          if (node.sub) content = '\\underset' + braced(node.sub) + '{' + content + '}';
          if (node.sup) content = '\\overset' + braced(node.sup) + '{' + content + '}';
          return content;
        }
        const simple = !compound(node.base) && ['symbol', 'fence', 'root', 'accent', 'style', 'fraction'].includes(node.base.type);
        return (simple ? write(node.base) : braced(node.base)) + bounds(node);
      }
      case 'nary': {
        let operator = sign(node.operator);
        if (!signNames.has(node.operator)) {
          warn('Для нестандартного знака оператора использована конструкция \\mathop. Проверьте пределы.');
          operator = '\\mathop{' + operator + '}';
        }
        const position = defaultPosition(node.operator) === node.position ? '' : node.position === 'limits' ? '\\limits' : '\\nolimits';
        return join([operator + position + bounds(node), argument(node.body)]);
      }
      case 'function': {
        if (node.name.type === 'symbol' && node.name.value === 'mod') return '\\mod' + braced(node.body);
        return join([functionName(node.name), argument(node.body)]);
      }
      case 'fence': {
        const { body, left, right } = node;
        if (body.type === 'matrix' && body.layout === 'matrix') {
          for (const [name, [l, r]] of environments) {
            // У cases в MathLive отдельный предел столбцов. Для широкой
            // сетки используем ниже явную левую скобку вокруг matrix.
            if (mathlive && name === 'cases' && body.rows.some(line => line.length > 2)) continue;
            if (left === l && right === r && (l || r)) return matrix(body, name);
          }
        }
        if (body.type === 'fraction' && body.bar === 'noBar' && left === '(' && right === ')') {
          return '\\binom' + braced(body.numerator) + braced(body.denominator);
        }
        const inner = (body.type === 'row' ? body.children : [body]).map((item, index) =>
          item.type === 'symbol' && item.kind === 'operator' && ['|', '∣', '‖'].includes(item.value)
            ? '\\middle' + (item.value === '‖' ? '\\Vert' : '|') : member(item, index));
        return join(['\\left' + delim(left), ...inner, '\\right' + delim(right)]);
      }
      case 'matrix': return matrix(node, node.aligned ? 'aligned' : node.layout === 'equations' ? 'gathered' : 'matrix');
      case 'accent': {
        const name = markNames.get(node.mark);
        if (name && name.startsWith('under') === (node.position === 'under')) return '\\' + name + braced(node.body);
        warn('Нестандартный акцент передан как подпись над или под выражением.');
        const command = node.position === 'over' ? '\\overset' : '\\underset';
        return command + '{' + sign(node.mark) + '}' + braced(node.body);
      }
      case 'style': {
        let result = write(node.body);
        if (node.variant && !styleNames.has(node.variant)) warn('Не удалось передать составное начертание в LaTeX.');
        if (styleNames.has(node.variant)) result = `\\${styleNames.get(node.variant)}{${result}}`;
        if (node.color) {
          const color = mathlive ? `{${node.color}}` : `[HTML]{${node.color.slice(1)}}`;
          result = `\\textcolor${color}{${result}}`;
        }
        return result;
      }
      case 'enclosure': return '\\' + (node.notation === 'box' ? 'boxed' : node.notation) + braced(node.body);
    }
  }
  return write(tree);
}
