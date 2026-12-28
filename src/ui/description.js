const names = new Map(Object.entries({
  '+':'плюс','−':'минус','-':'минус','=':'равно','≠':'не равно','≡':'тождественно равно',
  '≈':'приблизительно равно','<':'меньше','>':'больше','≤':'меньше или равно','≥':'больше или равно',
  '×':'умножить на','⋅':'умножить на','*':'умножить на','÷':'разделить на','/':'косая черта',
  '±':'плюс-минус','→':'стремится к','⇒':'следует','∞':'бесконечность','∈':'принадлежит',
  '°':'знак градуса','′':'штрих','″':'двойной штрих',
  '∪':'объединение','∩':'пересечение','∅':'пустое множество','∑':'сумма','∏':'произведение','∫':'интеграл','∮':'интеграл по контуру',
  'α':'альфа','β':'бета','γ':'гамма','δ':'дельта','ε':'эпсилон','θ':'тета','λ':'лямбда','μ':'мю',
  'π':'пи','ρ':'ро','σ':'сигма','φ':'фи','ω':'омега','Δ':'дельта прописная','Ω':'омега прописная',
  'ϕ':'фи','ϵ':'эпсилон','ζ':'дзета','η':'эта','ϑ':'тета','ι':'йота','κ':'каппа','ϰ':'каппа',
  'ν':'ню','ξ':'кси','ο':'омикрон','ϖ':'пи','ϱ':'ро','ς':'сигма','τ':'тау','υ':'ипсилон',
  'χ':'хи','ψ':'пси','Γ':'гамма прописная','Θ':'тета прописная','Λ':'лямбда прописная',
  'Ξ':'кси прописная','Π':'пи прописная','Σ':'сигма прописная','Υ':'ипсилон прописная',
  'Φ':'фи прописная','Ψ':'пси прописная',
  sin:'синус',cos:'косинус',tan:'тангенс',cot:'котангенс',ln:'натуральный логарифм',
  log:'логарифм',lim:'предел',min:'минимум',max:'максимум',exp:'экспонента',arcsin:'арксинус',
  x:'икс',y:'игрек',z:'зет',a:'а',b:'бэ',c:'цэ',n:'эн',i:'и',k:'ка',
  '(':'круглая','[':'квадратная','{':'фигурная','|':'вертикальная черта',
}));

const accents = new Map(Object.entries({
  '\u0302':'крышка','\u030c':'галочка','\u0303':'тильда','\u20d7':'стрелка вправо',
  '\u0307':'точка','\u0308':'две точки','\u20db':'три точки','\u20dc':'четыре точки',
  '\u0304':'черта','¯':'черта','\u0306':'дуга','\u0301':'ударение','\u0300':'гравис',
  '→':'стрелка вправо','←':'стрелка влево','↔':'двусторонняя стрелка','̲':'подчёркивание',
  '⏞':'фигурная скобка','⏟':'фигурная скобка','⏜':'круглая скобка','⏝':'круглая скобка',
}));
const pronounce = value => names.get(value) ?? value;
const sentence = value => value.endsWith('.') ? value : value+'.';
const words = values => values.filter(Boolean).join(' ');

// Produce plain text for both the accessible description and the reading dialog.
export function describe(tree) {
  function block(start, value, end) {
    return words([start+'.',sentence(read(value)),end+'.']);
  }
  function indices(node) {
    return words([
      node.sub && block('Нижний индекс',node.sub,'Конец нижнего индекса'),
      node.sup && block('Верхний индекс',node.sup,'Конец верхнего индекса'),
    ]);
  }
  function read(node) {
    if (!node) return 'пусто';
    switch(node.type) {
      case 'symbol': return node.kind==='operator' && node.value==='mod'?'по модулю':pronounce(node.value);
      case 'text': return node.value.trim() ? 'Текст «'+node.value+'»' : 'пробел';
      case 'row': return words(node.children.map(read)) || 'пусто';
      case 'fraction': return words(['Начало дроби.',
        block('Числитель',node.numerator,'Конец числителя'),
        block('Знаменатель',node.denominator,'Конец знаменателя'),'Конец дроби.']);
      case 'root': return words(['Начало корня.',node.degree && block('Степень корня',node.degree,'Конец степени корня'),
        block('Под корнем',node.body,'Конец корня')]);
      case 'script': return words([read(node.base),indices(node)]);
      case 'nary': return words([pronounce(node.operator),indices(node),block('Выражение',node.body,'Конец выражения')]);
      case 'function': return words([read(node.name),block('Аргумент',node.body,'Конец аргумента')]);
      case 'fence': return node.left==='|' && node.right==='|' ? block('Модуль',node.body,'Конец модуля') :
        words([node.left && 'Открывается скобка '+pronounce(node.left)+'.',read(node.body),
          node.right && 'Скобка закрывается.']);
      case 'matrix':
        if (node.layout==='equations') return words([
          `Начало многострочного выражения. Строк ${node.rows.length}.`,
          ...node.rows.map(([entry,right],i)=>words([`Строка ${i+1}.`,sentence(read(entry)),
            right && block('Точка выравнивания',right,'Конец строки')])),
          'Конец многострочного выражения.',
        ]);
        return words([
          `Начало матрицы. Строк ${node.rows.length}.`,
          ...node.rows.map((row,i)=>words([`Строка ${i+1}.`,
            ...row.map((cell,j)=>`Столбец ${j+1}. ${sentence(read(cell))}`)])),
          'Конец матрицы.',
        ]);
      case 'style': return words([node.color && 'Цвет '+node.color+'.',read(node.body)]);
      case 'accent': return words([node.position==='over'?'Знак сверху':'Знак снизу',accents.get(node.mark)??node.mark,read(node.body)]);
      case 'enclosure': return words([{box:'В рамке',cancel:'Зачёркнуто',phantom:'Скрыто'}[node.notation],read(node.body)]);
    }
  }
  return tree ? read(tree) : 'Формула пуста.';
}

export function linkDescription(field) {
  const exposed = document.getElementById('formulaDescription');
  const sink = field.shadowRoot?.querySelector('[part~="keyboard-sink"]');
  field.setAttribute('aria-describedby','formulaDescription hint warning');
  // The actual textbox is in a separate shadow tree. ARIA ID references cannot
  // cross it, so it needs a description with a local ID, too.
  let local, error;
  if (sink) {
    local=document.createElement('span');
    local.hidden=true;
    local.id='expression-description';
    // aria-errormessage needs an exposed target in the same shadow root.
    // The full expression remains a description, not part of the error.
    error=document.createElement('span');
    error.id='expression-error';
    error.style.cssText='position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap';
    field.shadowRoot.append(local,error);
    sink.setAttribute('aria-describedby',local.id);
    sink.setAttribute('lang','ru');
  }
  field.addEventListener('announce',event=>event.preventDefault());
  return (text,warning='')=>{
    if (exposed.textContent!==text) exposed.textContent=text;
    if (local && local.textContent!==text) local.textContent=text;
    if (sink) {
      const ids=warning ? (text===warning ? error.id : local.id+' '+error.id) : local.id;
      if(sink.getAttribute('aria-describedby')!==ids) sink.setAttribute('aria-describedby',ids);
    }
    if (error && error.textContent!==warning) {
      error.textContent=warning;
      if (warning) {
        sink.setAttribute('aria-errormessage',error.id);
        sink.setAttribute('aria-invalid','true');
      } else {
        sink.removeAttribute('aria-errormessage');
        sink.removeAttribute('aria-invalid');
      }
    }
  };
}
