// A matrix may have intentionally empty cells. A fraction or root inside a cell
// still needs its mandatory arguments. Never infer this from rendered glyphs.
export function blank(node) {
  if (!node) return true;
  if (node.type === 'row') return node.children.every(blank);
  if (node.type === 'style') return blank(node.body);
  return (node.type === 'symbol' || node.type === 'text') &&
    !node.value.replace(/[\s\u200B-\u200F\u2060-\u2064\uFEFF]/gu, '');
}

// A trailing binary operator may be deliberate. Look only at the top line
// of a fraction argument, never at a charge in a superscript or a text run.
function fractionHint(part, label) {
  while (part.type === 'style') part = part.body;
  if (part.type !== 'row') return '';
  let sign;
  for (let i=part.children.length-1; i>=0; i--) {
    let node = part.children[i];
    while (node.type === 'style') node = node.body;
    if (blank(node)) continue;
    if (!sign) {
      if (node.type !== 'symbol' || node.kind !== 'operator' || !['+', '−', '-', '=', '×', '÷'].includes(node.value)) return '';
      sign = node.value;
    } else {
      if (node.type === 'symbol' && node.kind === 'operator') return '';
      return 'Проверьте ' + label + '. Он заканчивается знаком «' + sign + '».';
    }
  }
  return '';
}

export function inspectTree(tree, supplied=false) {
  const missing = [];
  const matrices = [];
  let advisory = '';
  const kinds = new Set();
  let cells = 0, count = 0, emptyCell = false, emptyLastLine = false, separateBody = false;
  let fieldSign = false;
  function visit(node, followed=false, fence=null) {
    if (!node) return;
    count++;
    kinds.add(node.type);
    const required = (item, message, fence=null) => {
      if (blank(item)) missing.push(message);
      visit(item, false, fence);
    };
    function requiredBody(message) {
      // Сосед после обязательного, но пустого аргумента, как и прежде,
      // требует подтверждения. Подсказка об остальных узлах его не добавляет.
      if (supplied && followed && blank(node.body)) separateBody=true;
      else required(node.body,message);
    }
    switch (node.type) {
      case 'symbol':
        if (node.kind==='operator' && ['°','″'].includes(node.value)) fieldSign=true;
        break;
      case 'row': {
        const last=node.children.findLastIndex(child=>!blank(child));
        node.children.forEach((child,i)=>visit(child,i<last));
        break;
      }
      case 'fraction':
        advisory ||= fractionHint(node.numerator, 'числитель') || fractionHint(node.denominator, 'знаменатель');
        required(node.numerator, 'Заполните числитель дроби.');
        required(node.denominator, 'Заполните знаменатель дроби.');
        break;
      case 'root':
        required(node.body, 'Введите выражение под корнем.');
        if (node.degree) required(node.degree, 'Укажите степень корня.');
        break;
      case 'script': case 'nary':
        if (node.type === 'script') required(node.base, 'Заполните основание индекса или степени.');
        else if (node.sub || node.sup) requiredBody('Введите выражение после знака оператора.');
        else visit(node.body);
        if (node.sub) required(node.sub, 'Заполните нижний индекс.');
        if (node.sup) required(node.sup, 'Заполните верхний индекс.');
        break;
      case 'matrix':
        if (node.layout === 'matrix') matrices.push({ rows:node.rows, left:fence?.left, right:fence?.right });
        if (node.layout==='equations' && blank(node.rows.at(-1)[0])) emptyLastLine=true;
        for (const [index,line] of node.rows.entries()) for (const item of line) {
          cells++;
          if (node.layout==='equations') required(item, `Заполните строку ${index+1} многострочного выражения.`);
          else {
            if (blank(item)) emptyCell = true;
            visit(item);
          }
        }
        break;
      case 'function':
        visit(node.name);
        if (node.body.type==='fence') required(node.body.body, 'Заполните аргумент функции.',node.body);
        else if (node.name.type==='script') requiredBody('Заполните аргумент функции.');
        else visit(node.body);
        break;
      case 'accent': case 'enclosure':
        required(node.body, 'Заполните выражение под знаком оформления.');
        break;
      case 'fence': visit(node.body, false, node); break;
      case 'style': visit(node.body, false, fence); break;
    }
  }
  visit(tree);
  if (!missing.length && blank(tree)) missing.push('Введите выражение.');
  return { missing, advisory, emptyCell, emptyLastLine, separateBody, fieldSign, kinds, cells, count, matrices };
}
