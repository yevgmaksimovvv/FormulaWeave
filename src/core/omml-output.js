import { isBinaryMod } from './notation.js';
import { escapeXML, office, word } from './xml.js';

const tag = (name, body) => `<m:${name}>${body}</m:${name}>`;
const val = (name, value) => `<m:${name} m:val="${escapeXML(value)}"/>`;
const flag = name => val(name, '1');

function run(value, normal, { variant, color }, aligned = false) {
  const bold = variant?.includes('bold'), italic = variant?.includes('italic');
  let math = '', font = '';
  if (normal) {
    math = '<m:nor/>';
    if (bold) font += '<w:b/>';
    if (italic) font += '<w:i/>';
  } else if (variant) {
    const script = ['double-struck', 'fraktur', 'script', 'sans-serif', 'monospace']
      .find(name => variant.includes(name));
    if (script) math = val('scr', script);
    math += val('sty', bold ? italic ? 'bi' : 'b' : italic ? 'i' : 'p');
  }
  if (color) font += `<w:color w:val="${color.slice(1)}"/>`;
  if (aligned) math += '<m:aln/>';
  const pr = (math ? tag('rPr', math) : '') + (font ? `<w:rPr>${font}</w:rPr>` : '');
  const space = /^\s|\s$/u.test(value) ? ' xml:space="preserve"' : '';
  return tag('r', pr + `<m:t${space}>${escapeXML(value)}</m:t>`);
}

export function writeOMML(tree, warn) {
  function write(node, face, aligned = false) {
    const child = item => write(item, face);
    function arg(key, item) {
      if (!item) return `<m:${key}/>`;
      const context = face.name && key !== 'e' ? { ...face, name: false } : face;
      return tag(key, write(item, context));
    }
    const body = () => arg('e', node.body);
    const bounds = () => arg('sub', node.sub) + arg('sup', node.sup);
    switch (node.type) {
      case 'row': return node.children.map(child).join('');
      case 'symbol': {
        if (isBinaryMod(node)) warn('В OMML оператор mod передан прямым шрифтом. Проверьте его роль и интервалы при переносе.');
        const upright = (face.name || isBinaryMod(node)) && !face.variant;
        return run(node.value, false, upright ? { ...face, variant: 'normal' } : face, aligned);
      }
      case 'text':
        if (face.variant && !['normal', 'bold', 'italic', 'bold-italic'].includes(face.variant)) {
          warn('В текстовой вставке OMML не перенесено специальное начертание.');
        }
        return run(node.value, true, face);
      case 'fraction': {
        const pr = node.bar === 'bar' ? '' : tag('fPr', val('type', node.bar));
        return tag('f', pr + arg('num', node.numerator) + arg('den', node.denominator));
      }
      case 'root': {
        const pr = node.degree ? '' : tag('radPr', flag('degHide'));
        return tag('rad', pr + arg('deg', node.degree) + body());
      }
      case 'script': {
        if (node.position === 'limits') {
          let result = child(node.base);
          if (node.sub) result = tag('limLow', tag('e', result) + arg('lim', node.sub));
          if (node.sup) result = tag('limUpp', tag('e', result) + arg('lim', node.sup));
          return result;
        }
        const base = arg('e', node.base);
        if (node.position === 'pre') return tag('sPre', bounds() + base);
        if (node.sub && node.sup) return tag('sSubSup', base + bounds());
        return node.sub ? tag('sSub', base + arg('sub', node.sub)) : tag('sSup', base + arg('sup', node.sup));
      }
      case 'nary': {
        const placement = node.position === 'side' ? 'subSup' : 'undOvr';
        let props = val('chr', node.operator) + val('limLoc', placement);
        if (!node.sub) props += flag('subHide');
        if (!node.sup) props += flag('supHide');
        return tag('nary', tag('naryPr', props) + bounds() + body());
      }
      case 'function': {
        const name = write(node.name, { ...face, name: true });
        return tag('func', tag('fName', name) + body());
      }
      case 'fence': {
        const props = val('begChr', node.left) + val('endChr', node.right);
        const fields = [[]];
        const items = node.body.type === 'row' ? node.body.children : [node.body];
        for (const item of items) {
          if (item.type === 'symbol' && item.kind === 'operator' && item.value === '∣') fields.push([]);
          else fields.at(-1).push(item);
        }
        // Для соседних m:e Word показывает стандартный вертикальный разделитель.
        // Вложенные скобки и их разделители принадлежат собственному узлу m:d.
        if (fields.length > 64) {
          warn('В скобках больше 64 частей. Разделители записаны как обычные знаки.');
          return tag('d', tag('dPr', props) + body());
        }
        const args = fields.map(field => tag('e', field.map(child).join(''))).join('');
        return tag('d', tag('dPr', props) + args);
      }
      case 'matrix': {
        if (node.aligned) {
          // m:aln belongs to the first run after the alignment point.
          const lines = node.rows.map(([left, right]) => {
            const parts = right.type === 'row' ? right.children : [right];
            if (parts[0]?.type !== 'symbol') {
              warn('В Word точка выравнивания перед составным выражением не сохранится. Оставьте исходник LaTeX.');
              return child(left) + child(right);
            }
            return child(left) + write(parts[0], face, true) + parts.slice(1).map(child).join('');
          });
          return tag('eqArr', lines.map(line => tag('e', line)).join(''));
        }
        if (node.layout === 'equations') return tag('eqArr', node.rows.map(([entry]) => arg('e', entry)).join(''));
        if (node.rows.some(r => r.length > 64)) warn('В матрице больше 64 столбцов. Проверьте поддержку в редакторе Office.');
        return tag('m', node.rows.map(r => tag('mr', r.map(c => arg('e', c)).join(''))).join(''));
      }
      case 'accent': {
        const top = node.position === 'over';
        const pos = val('pos', top ? 'top' : 'bot');
        if (node.mark === '¯' || node.mark === '̲') return tag('bar', tag('barPr', pos) + body());
        if (top && /^\p{M}$/u.test(node.mark)) return tag('acc', tag('accPr', val('chr', node.mark)) + body());
        const props = val('chr', node.mark) + pos + val('vertJc', top ? 'bot' : 'top');
        return tag('groupChr', tag('groupChrPr', props) + body());
      }
      case 'enclosure': {
        if (node.notation === 'phantom') return tag('phant', tag('phantPr', val('show', '0')) + body());
        const strike = ['hideTop', 'hideBot', 'hideLeft', 'hideRight', 'strikeBLTR'];
        const pr = node.notation === 'cancel' ? tag('borderBoxPr', strike.map(flag).join('')) : '';
        return tag('borderBox', pr + body());
      }
      case 'style': return write(node.body, { ...face, variant: node.variant ?? face.variant, color: node.color ?? face.color });
    }
  }
  return `<m:oMath xmlns:m="${office}" xmlns:w="${word}">${write(tree, {})}</m:oMath>`;
}
