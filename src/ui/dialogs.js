import { setupSearch } from './palette.js';
const $ = id=>document.getElementById(id);
const examples=[
  ['Дробь с корнем','\\frac{\\sqrt{x+1}}{y-2}','<mfrac><msqrt><mi>x</mi><mo>+</mo><mn>1</mn></msqrt><mrow><mi>y</mi><mo>−</mo><mn>2</mn></mrow></mfrac>'],
  ['Теорема Пифагора','a^2+b^2=c^2','<msup><mi>a</mi><mn>2</mn></msup><mo>+</mo><msup><mi>b</mi><mn>2</mn></msup><mo>=</mo><msup><mi>c</mi><mn>2</mn></msup>'],
  ['Площадь круга','S=\\pi r^2','<mi>S</mi><mo>=</mo><mi>π</mi><msup><mi>r</mi><mn>2</mn></msup>'],
  ['Интеграл','\\int_0^1 x^2\\,dx=\\frac13','<msubsup><mo>∫</mo><mn>0</mn><mn>1</mn></msubsup><msup><mi>x</mi><mn>2</mn></msup><mi>d</mi><mi>x</mi><mo>=</mo><mfrac><mn>1</mn><mn>3</mn></mfrac>']
];
export function setupDialogs(load,description,settings,reorder,matrix) {
  const dialog=$('dialog'), body=$('dialogBody');
  let reviewObserver;
  function open(title,html) {
    reviewObserver?.disconnect();
    $('dialogTitle').textContent=title;
    dialog.removeAttribute('aria-describedby');
    body.innerHTML=html;
    const structure=body.querySelector('#structureDescription');
    if(structure) {
      structure.textContent=description();
      dialog.setAttribute('aria-describedby',structure.id);
    }
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop=0;
  }
  dialog.addEventListener('close',()=>{if(!dialog.open) reviewObserver?.disconnect();});
  $('close').onclick=()=>dialog.close();
  dialog.addEventListener('click',event=>{
    if(event.target!==dialog) return;
    const rect=dialog.getBoundingClientRect();
    if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom) dialog.close();
  });
  $('examples').onclick=()=>{
    open('Примеры формул',examples.map(([label,_,math])=>
      `<button class="choice">${label}<math aria-hidden="true">${math}</math></button>`
    ).join('')+'<p>Пример заменит текущую формулу. Вернуть её можно сочетанием <kbd>Ctrl + Z</kbd>.</p>');
    body.querySelectorAll('button').forEach((btn,i)=>btn.onclick=()=>{
      dialog.close();
      load(examples[i][1]);
    });
    body.querySelector('button').focus();
  };
  $('shortcuts').onclick=()=>{
    open('Сочетания клавиш',`<dl class="key-list">
    <dt>К формуле</dt><dd><kbd>Alt + 1</kbd></dd>
    <dt>К быстрому вводу</dt><dd><kbd>Alt + 2</kbd></dd>
    <dt>К инструментам</dt><dd><kbd>Alt + 3</kbd></dd>
    <dt>Структура формулы</dt><dd><kbd>Alt + 4</kbd></dd>
    <dt>Перенос и обёртки</dt><dd><kbd>Alt + 8</kbd></dd>
    <dt>Поиск символов и шаблонов</dt><dd><kbd>Alt + 5</kbd></dd>
    <dt>Копировать формулу</dt><dd><kbd>Ctrl + C</kbd></dd>
    <dt>Вставить в формулу</dt><dd><kbd>Ctrl + V</kbd></dd>
    <dt>Сменить инструмент</dt><dd><kbd>←</kbd> <kbd>→</kbd></dd>
    <dt>Перейти к кнопкам</dt><dd><kbd>Tab</kbd></dd>
    <dt>Вставить шаблон</dt><dd><kbd>Enter</kbd></dd>
    <dt>К пустому полю</dt><dd><kbd>Tab</kbd></dd>
    <dt>К предыдущему полю</dt><dd><kbd>Shift + Tab</kbd></dd>
    <dt>Отменить действие</dt><dd><kbd>Ctrl + Z</kbd></dd>
    <dt>Повторить действие</dt><dd><kbd>Ctrl + Y</kbd></dd>
    <dt>Закрыть окно</dt><dd><kbd>Esc</kbd></dd>
  </dl>
  <h3>Быстрый ввод LaTeX</h3>
  <label><input id="latexEnabled" type="checkbox"> Подсказки, переходы и подсветка скобок</label>
  <p>Введите \\fr и нажмите Enter. Tab ведёт к следующему аргументу, Shift + Tab возвращает к предыдущему. Esc отклоняет подсказку.</p>
  <p id="latexHelp">По одному сокращению на строку, например <code>sq = \\sqrt{}</code>. Наберите <code>\\sq</code> и нажмите Enter. Для аргумента оставьте пустые скобки {}.</p>
  <label for="latexSnippets">Личные сокращения</label>
  <textarea id="latexSnippets" aria-describedby="latexHelp" spellcheck="false" rows="3" maxlength="4096"></textarea>
  <button id="latexSave">Сохранить</button>`);
    settings();
  };
  $('word-guide').onclick=()=>open('Надстройка для Word',`
    <p>Ярлык в меню «Пуск» открывает редактор в браузере. Чтобы работать прямо в документе, откройте его в Word и выберите <b>FormulaWeave → Открыть редактор</b>.</p>
    <p>Для надстройки нужны Windows 11 x64, настольный Word x64, .NET Framework 4.8 или новее и Microsoft Edge WebView2 Runtime.</p>
    <p>Если надстройка ещё не установлена, понадобится отдельный установщик из готового комплекта. В переносимый ZIP он не входит.</p>
    <p>Установщик без подписи издателя. Попросите отправителя передать SHA-256 по отдельному доверенному каналу и сверьте сумму файла. Сохраните документы, закройте Word и запустите <b>FormulaWeave-&lt;версия&gt;-Setup-x64.exe</b>.</p>`);
  $('guide').onclick=()=>open('Как работать с формулами',`
    <div class="task-guide">
      <details open><summary>Набрать дробь с корнем</summary>
        <p>Нажмите <b>Дробь</b>, затем <b>Корень</b>. Введите <b>x+1</b>, нажмите <kbd>Tab</kbd> и наберите <b>y−2</b>. Сумма останется под корнем, разность под чертой.</p>
        <p>Тот же результат даёт <code>sqrt(x+1)/(y-2)</code> в режиме «Авто». Чтобы взять под корень часть готовой формулы, выделите её и нажмите <b>Корень</b>.</p>
      </details>
      <details><summary>Исправить знаменатель</summary>
        <p>Поставьте курсор после двойки. Нажмите <kbd>Shift + ←</kbd> и наберите 5. В знаменателе появится y−5. Отмена — <kbd>Ctrl + Z</kbd>, повтор — <kbd>Ctrl + Y</kbd>.</p>
      </details>
      <details><summary>Восстановить черновик</summary>
        <p>Под строкой ввода раскройте <b>Черновики</b>, сверьте метку и время и нажмите <b>Восстановить</b>. При непустом вводе подтвердите замену. Откроется независимая копия. Если ошиблись, нажмите <kbd>Ctrl + Z</kbd>.</p>
      </details>
      <details><summary>Отменить группу правок</summary>
        <p>В разделе <b>Документ</b> выйдите из текстового поля и нажмите <kbd>Ctrl + Z</kbd>. Отменится вся группа. Повтор — <kbd>Ctrl + Y</kbd>. Ранее скачанная копия останется на диске. Если меняли оригинал в Word, отмените группу в самом Word.</p>
      </details>
      <details><summary>Вставить в Word</summary>
        <p>С установленной надстройкой выберите в Word <b>FormulaWeave → Открыть редактор</b>. Введите x+1, проверьте документ и место, нажмите <b>Применить в Word</b>. Ошибочную вставку отмените в Word. Если цель изменилась, сохраните ввод и заново получите выделение.</p>
      </details>
      <details><summary>Передать в Google Документы</summary>
        <p>Выделите всю формулу через <kbd>Alt + 1</kbd> и <kbd>Ctrl + A</kbd>. Выберите <b>Google Docs</b>, нажмите <b>Копировать как…</b>. Дождитесь подтверждения и вставьте в документ. Строка LaTeX может остаться текстом. Если нужно, отмените вставку в документе.</p>
        <p>В формуле <kbd>Ctrl + C</kbd> копирует выделенный фрагмент или всю формулу. Если браузер поддерживает несколько форматов, к тексту может добавиться MathML. Для точной записи выберите «Исходник» и нажмите «Копировать как…». В строке ввода копируется выделенный текст. При отказе браузера скопируйте выделенную запись в открывшемся окне.</p>
      </details>
      <details><summary>Сохранить LaTeX</summary>
        <p>Выберите <b>Файл → В файл → LaTeX</b>. Сверьте запись и нажмите <b>Сохранить файл</b> или <b>Отмена</b>. Проверьте копию .tex в загрузках браузера.</p>
      </details>
      <details><summary>Открыть копию из библиотеки</summary>
        <p>Нажмите <b>В библиотеку</b>, задайте имя и нажмите Enter. В библиотеке найдите запись и выберите <b>Вставить копию</b>. Изменения в редакторе не заменяют шаблон. Для отмены используйте <kbd>Ctrl + Z</kbd>.</p>
      </details>
    </div>`);
  $('structure').onclick=()=>{
    open('Структура формулы','<p id="structureDescription" class="readable"></p>');
    if(matrix?.available()) {
      const button=document.createElement('button');
      button.id='openMatrix';
      button.textContent='Строки и столбцы матрицы';
      button.onclick=matrix.open;
      body.prepend(button);
    }
    const action=document.createElement('button');
    action.id='openReorder';
    action.textContent='Перенести или обернуть · Alt + 8';
    action.onclick=reorder;
    body.append(action);
  };

  function copyDialog({title, message, text, warnings=[], confirm}) {
    open(title,'');
    let checks, more, button;
    if(warnings.length) {
      checks=document.createElement('div');
      checks.id='copy-warnings';
      checks.setAttribute('role','region');
      checks.setAttribute('aria-label','Предупреждения перед копированием');
      more=document.createElement('div');
      more.id='copy-more';
      more.hidden=true;
      const list=document.createElement('ul');
      list.className='warnings';
      for(const warning of warnings) {
        const item=document.createElement('li');
        item.textContent=warning;
        list.append(item);
      }
      checks.append(list);
      body.append(checks,more);
    }
    const explanation=document.createElement('p');
    explanation.textContent=message;
    const result=document.createElement('textarea');
    result.setAttribute('aria-label','Текст для копирования');
    result.className='output';
    result.rows=4;
    result.value=text;
    result.readOnly=true;
    result.spellcheck=false;
    body.append(explanation,result);
    if(confirm) {
      button=document.createElement('button');
      button.className='primary';
      button.textContent='Скопировать';
      if(checks) button.setAttribute('aria-describedby',checks.id);
      button.onclick=()=>{
        dialog.close();
        confirm();
      };
      body.append(button);
    }
    if(checks) {
      let reviewed=false;
      function updateReview() {
        if(!checks.isConnected || !dialog.open) return;
        const overflow=checks.scrollHeight>checks.clientHeight+1;
        more.hidden=!overflow;
        if(overflow) {
          checks.tabIndex=0;
          checks.setAttribute('aria-describedby',more.id);
          const end=checks.scrollTop+checks.clientHeight>=checks.scrollHeight-1;
          if(end) reviewed=true;
          more.textContent=end?'Конец списка':'↓ Прокрутите список или нажмите End';
        } else {
          checks.removeAttribute('tabindex');
          checks.removeAttribute('aria-describedby');
        }
        if(button) {
          const held=button===document.activeElement;
          button.disabled=overflow && !reviewed;
          if(held && button.disabled) checks.focus({preventScroll:true});
        }
      }
      checks.scrollTop=0;
      updateReview();
      checks.addEventListener('scroll',updateReview,{passive:true});
      reviewObserver=new ResizeObserver(updateReview);
      reviewObserver.observe(checks);
      reviewObserver.observe(checks.firstElementChild);
    }
    if(button) {
      (button.disabled?checks:button).focus({preventScroll:true});
    } else {
      if(checks) result.setAttribute('aria-describedby',checks.id);
      if(checks?.tabIndex===0 &&
          result.getBoundingClientRect().bottom>dialog.getBoundingClientRect().bottom) {
        checks.focus({preventScroll:true});
        result.setSelectionRange(0,result.value.length);
      } else {
        result.focus({preventScroll:true});
        result.select();
      }
    }
    dialog.scrollTop=0;
  }
  function search(choose) {
    open('Поиск символов и шаблонов',
      '<label for="paletteQuery">Название, знак или команда TeX</label>'+
      '<input id="paletteQuery" role="combobox" aria-controls="paletteResults" aria-autocomplete="list" aria-expanded="true" aria-describedby="paletteKeys" autocomplete="off" spellcheck="false" autofocus>'+
      '<div id="paletteKeys">↑ ↓ Выбор · Enter Вставить · Esc Отмена</div>'+
      '<div id="paletteStatus" role="status"></div>'+
      '<div id="paletteResults" role="listbox" aria-label="Результаты поиска" tabindex="0"></div>');
    setupSearch(item=>{
      dialog.close();
      choose(item);
    });
  }
  return {copyDialog,search,open};
}
