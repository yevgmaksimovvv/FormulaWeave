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

// Command spelling and glyph case matter: \Delta is not \delta.
const commands={
  fraction:['frac'],root:['sqrt'],sum:['sum'],integral:['int'],limit:['lim'],matrix:['pmatrix','begin{pmatrix}'],
  '≠':['neq'],'≤':['leq'],'≥':['geq'],'→':['rightarrow'],'⇒':['implies'],'∅':['varnothing'],
};
const aliases={
  fraction:['/','обыкновенная дробь'],root:['√','квадратный корень','square root'],
  power:['^','exponent','superscript','верхний индекс'],index:['_','subscript','нижний индекс'],
  brackets:['()','parentheses','круглые скобки'],absolute:['|','absolute value','модуль числа'],
  sum:['∑','summation'],integral:['∫','определённый интеграл'],matrix:['матрица 2×2'],
  '±':['plus minus','plus or minus','плюс минус'],'×':['multiply','multiplication','умножить'],
  '÷':['division','divide','разделить'],'⋅':['dot','умножить точкой'],
  '≠':['not equal','неравенство'],'≈':['примерно равно','приближенно равно','approximately equal','almost equal'],
  '≤':['less than or equal'],'≥':['greater than or equal'],'→':['right arrow','стремится к'],
  '⇒':['implies','влечёт'],'∞':['infinity'],'∈':['element of','belongs to','member of','элемент множества','входит в'],
  '∪':['union'],'∩':['intersection'],'∅':['empty set'],'∮':['contour integral','closed line integral','контурный интеграл','интеграл по замкнутому контуру'],
  'ε':['epsilon'],'φ':['phi'],'Δ':['capital delta'],'Ω':['capital omega'],
  sin:['sine'],cos:['cosine'],tan:['tangent'],cot:['cotangent'],log:['logarithm'],
  ln:['natural logarithm','натуральный логарифм'],min:['minimum'],max:['maximum'],exp:['exponential'],arcsin:['arcsine'],
};
const normalize=value=>value.trim().toLowerCase().replaceAll('ё','е').replace(/\s+/g,' ');
const catalog=Object.entries(items).flatMap(([group,rows])=>{
  const entries=group==='symbols' ? [...rows,['Интеграл по контуру','∮','\\oint']] : rows;
  return entries.map(([name,glyph,latex])=>{
    const template=group==='templates'?glyph:null;
    const tex=commands[glyph]?.slice()??[];
    if(!template) tex.unshift(latex.split('\\')[1]);
    const names=[name,...tex.filter(word=>word===word.toLowerCase()),...(template?[template]:[]),...(aliases[glyph]??[])].map(normalize);
    return {name,glyph,latex,template,tex,names};
  });
});

export function searchPalette(query) {
  const raw=query.trim();
  if(!raw) return catalog;
  if(raw.startsWith('\\')) return catalog.filter(item=>item.tex.includes(raw.slice(1)));
  const key=normalize(raw);
  const hits=[];
  for(const item of catalog) {
    const {template,glyph,tex,names}=item;
    const rank=(!template && glyph===raw) || tex.includes(raw) ? 0 :
      names.includes(key) ? 1 :
      names.some(name=>name.startsWith(key)) || tex.some(name=>name.startsWith(raw)) ? 2 :
      names.some(name=>name.includes(' '+key)) ? 3 : -1;
    if(rank>=0) hits.push({item,rank});
  }
  return hits.sort((a,b)=>a.rank-b.rank).map(hit=>hit.item);
}

export function setupSearch(choose) {
  const query=document.getElementById('paletteQuery');
  const list=document.getElementById('paletteResults');
  const status=document.getElementById('paletteStatus');
  let matches=[],index=0;
  function select(next) {
    list.children[index]?.setAttribute('aria-selected','false');
    index=next;
    const option=list.children[index];
    option.setAttribute('aria-selected','true');
    for(const node of [query,list]) node.setAttribute('aria-activedescendant',option.id);
    option.scrollIntoView({block:'nearest'});
  }
  function update() {
    matches=searchPalette(query.value);
    for(const node of [query,list]) node.removeAttribute('aria-activedescendant');
    list.hidden=!matches.length;
    query.setAttribute('aria-expanded',String(!list.hidden));
    status.textContent=list.hidden?'Ничего не найдено. Попробуйте другое название или знак.':'Найдено '+matches.length;
    list.replaceChildren(...matches.map((item,i)=>{
      const option=document.createElement('div');
      option.id='paletteOption'+i;
      option.setAttribute('role','option');
      option.setAttribute('aria-label',[
        item.template ? '' : item.glyph, item.name, item.tex.length ? '\\'+item.tex[0] : '',
      ].filter(Boolean).join(' '));
      option.setAttribute('aria-selected','false');
      const preview=document.createElement('span');
      preview.setAttribute('aria-hidden','true');
      if(item.template) preview.innerHTML=templateIcon(item.template);
      else preview.textContent=item.glyph;
      const label=document.createElement('span');
      label.className='palette-name';
      label.textContent=item.name;
      if(item.tex.length) {
        const code=document.createElement('code');
        code.textContent='\\'+item.tex[0];
        code.setAttribute('aria-hidden','true');
        label.append(code);
      }
      option.append(preview,label);
      option.onclick=()=>choose(item);
      return option;
    }));
    if(matches.length) select(0);
  }
  function navigate(event) {
    if(!matches.length || event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
    if(event.key==='ArrowDown' || event.key==='ArrowUp') {
      event.preventDefault();
      select((matches.length+index+(event.key==='ArrowUp'?-1:1))%matches.length);
    } else if(event.key==='Enter' || event.key===' ' && event.target===list) {
      event.preventDefault();
      choose(matches[index]);
    }
  }
  query.oninput=update;
  query.onkeydown=list.onkeydown=navigate;
  query.focus();
  update();
}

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
