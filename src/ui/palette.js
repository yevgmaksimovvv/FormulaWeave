import {templateIcon} from './icons.js';
const templates = [
  ['Дробь', 'fraction', '\\frac{#0}{#?}'],
  ['Корень', 'root', '\\sqrt{#0}'],
  ['Степень', 'power', '#0^{#?}'],
  ['Индекс', 'index', '#0_{#?}'],
  ['Скобки', 'brackets', '\\left(#0\\right)'],
  ['Модуль', 'absolute', '\\left|#0\\right|'],
  ['Сумма', 'sum', '\\sum_{#?}^{#?}#0'],
  ['Интеграл', 'integral', '\\int_{#?}^{#?}#0'],
  ['Предел', 'limit', '\\lim_{#?\\to #?}#0'],
  ['Матрица', 'matrix', '\\begin{pmatrix}#0&#?\\\\#?&#?\\end{pmatrix}']
];
const symbols = [
  ['Плюс-минус','±','\\pm'], ['Умножение','×','\\times'], ['Деление','÷','\\div'], ['Точка','⋅','\\cdot'],
  ['Не равно','≠','\\ne'], ['Приблизительно равно','≈','\\approx'], ['Меньше или равно','≤','\\le'],
  ['Больше или равно','≥','\\ge'], ['Стрелка','→','\\to'], ['Следует','⇒','\\Rightarrow'],
  ['Бесконечность','∞','\\infty'], ['Принадлежит','∈','\\in'], ['Объединение','∪','\\cup'],
  ['Пересечение','∩','\\cap'], ['Пустое множество','∅','\\emptyset'],
  ['Альфа','α','\\alpha'], ['Бета','β','\\beta'], ['Гамма','γ','\\gamma'], ['Дельта','δ','\\delta'],
  ['Эпсилон','ε','\\varepsilon'], ['Тета','θ','\\theta'], ['Лямбда','λ','\\lambda'], ['Мю','μ','\\mu'],
  ['Пи','π','\\pi'], ['Ро','ρ','\\rho'], ['Сигма','σ','\\sigma'], ['Фи','φ','\\varphi'],
  ['Омега','ω','\\omega'], ['Дельта прописная','Δ','\\Delta'], ['Омега прописная','Ω','\\Omega']
];
const functions = [
  ['Синус','sin'],['Косинус','cos'],['Тангенс','tan'],['Котангенс','cot'],['Логарифм','log'],
  ['Нат. лог.','ln'], ['Минимум','min'],['Максимум','max'],['Экспонента','exp'],['Арксинус','arcsin']
].map(([label, fn]) => [label, fn, `\\${fn}\\left(#0\\right)`]);
const items = { templates, symbols, functions };

function arrowKey(event, index, length, columns) {
  const jump = {ArrowLeft:-1, ArrowRight:1, ArrowDown:columns, ArrowUp:-columns,
    Home:-index, End:length-1-index}[event.key];
  if (jump == null) return;
  event.preventDefault();
  return (length+index+jump)%length;
}

export function setupPalette(add) {
  const tabs = [...document.querySelectorAll('.tabs [role=tab]')];
  const palette = document.getElementById('palette');
  const more = document.getElementById('moreTemplates');
  const quickCount = 4;
  let expanded = false;
  const indices = { templates:0, symbols:0, functions:0 };
  let active = 'templates';

  function activate(tab) {
    active = tab.id;
    tabs.forEach(b => {
      b.setAttribute('aria-selected', String(b === tab));
      b.tabIndex = b === tab ? 0 : -1;
    });
    palette.setAttribute('aria-labelledby',active);
    const group = document.createElement('div');
    group.setAttribute('role','toolbar');
    group.setAttribute('aria-label',tab.textContent);
    group.className = 'tools';
    more.hidden = active !== 'templates';
    const compact = !more.hidden && !expanded;
    palette.parentElement.classList.toggle('compact', compact);
    const visible = compact ? templates.slice(0, quickCount) : items[active];
    visible.forEach(([name, glyph, latex], i) => {
      const btn=document.createElement('button');
      btn.className='tile';
      btn.title=name;
      btn.tabIndex=indices[active]===i ? 0 : -1;
      if (active==='symbols') {
        btn.textContent=glyph;
        btn.classList.add('symbol');
        btn.setAttribute('aria-label',name);
      } else {
        const image = active==='templates' ? templateIcon(glyph) : `<span class="function-name" aria-hidden="true">${glyph}</span>`;
        btn.innerHTML=image+`<span>${name}</span>`;
      }
      btn.addEventListener('pointerdown',event=>{
        if(event.pointerType==='mouse') event.preventDefault();
      });
      btn.addEventListener('click',()=>{
        focusTile(i,false);
        add(latex,active==='templates'?glyph:null);
      });
      group.append(btn);
    });
    palette.replaceChildren(group);
  }

  function focusTile(index,focus=true) {
    const buttons = [...palette.querySelectorAll('button')];
    buttons[indices[active]].tabIndex=-1;
    indices[active]=index;
    buttons[index].tabIndex=0;
    if(focus) buttons[index].focus();
  }
  palette.addEventListener('keydown',event=>{
    if(event.key==='ArrowUp'||event.key==='ArrowDown') {
      event.preventDefault();
      // The final row of functions has wider buttons on a narrow screen.
      const bounds=[...palette.querySelectorAll('button')].map(b=>b.getBoundingClientRect());
      const here=bounds[indices[active]];
      const rows=[...new Set(bounds.map(rect=>rect.top))];
      const row=rows.indexOf(here.top)+(event.key==='ArrowUp'?-1:1);
      if(row<0) tabs.find(b=>b.id===active).focus();
      else if(row<rows.length) {
        const center=here.left+here.width/2;
        const nearest=bounds.map(({left,width,top},index)=>({
          index,distance:top===rows[row]?Math.abs(left+width/2-center):Infinity
        })).sort((a,b)=>a.distance-b.distance)[0];
        focusTile(nearest.index);
      }
      return;
    }
    const index=arrowKey(event,indices[active],palette.querySelectorAll('button').length,1);
    if(index!=null) focusTile(index);
  });
  tabs.forEach((tab,i)=>{
    tab.addEventListener('click',()=>activate(tab));
    tab.addEventListener('keydown',event=>{
      if(event.key==='ArrowDown') {
        event.preventDefault();
        focusTile(indices[active]);
        return;
      }
      const index=arrowKey(event,i,tabs.length,1);
      if(index==null) return;
      activate(tabs[index]);
      tabs[index].focus();
    });
  });
  function showTemplates(all) {
    expanded = all;
    if (!all && indices.templates >= quickCount) indices.templates = 0;
    more.setAttribute('aria-expanded', String(all));
    more.querySelector('span').textContent = all ? 'Свернуть шаблоны' : `Ещё ${templates.length - quickCount} шаблонов`;
    activate(tabs[0]);
    if (all) focusTile(quickCount);
  }
  more.addEventListener('click', () => showTemplates(!expanded));
  showTemplates(false);
  return () => {
    const tab=tabs.find(b=>b.id===active);
    tab.classList.add('hotkey');
    tab.addEventListener('blur',()=>tab.classList.remove('hotkey'),{once:true});
    tab.focus({focusVisible:true});
  };
}
