import { builtIn, methods, sample } from './tasks.js';

const $ = id => document.getElementById(id);
const count = (id, label) => `<label>${label}
  <input id="${id}" type="number" inputmode="numeric" min="0" max="9999" step="1" placeholder="Нет данных">
</label>`;
const number = id => $(id).value === '' ? null : Number($(id).value);

export function questionnaire(screen, result, position, finish) {
  const local = builtIn(result.method);
  screen(`
    <div class="phase">${methods[result.method]} · Время остановлено</div>
    <h1>Как прошло задание ${position}?</h1>
    <p>Все ответы добровольные. Если вы не вели счёт, оставьте поле пустым.</p>
    <form id="questions" autocomplete="off">
      <fieldset class="effort">
        <legend>Насколько трудно было выполнить задание?</legend>
        <div class="scale">${[1, 2, 3, 4, 5, 6, 7].map(n =>
          `<label><input type="radio" name="effort" value="${n}"><span>${n}</span></label>`).join('')}</div>
        <div class="ends"><span>Очень легко</span><span>Очень трудно</span></div>
      </fieldset>
      <div class="questions">
        ${count('errors', 'Сколько ошибок вы заметили?')}
        ${count('requests', 'Сколько раз просили о помощи?')}
        <label>Вам помогали?
          <select id="assistance">
            <option value="">Не указывать</option>
            <option value="no">Нет</option>
            <option value="yes">Да</option>
          </select>
        </label>
        <label>Где было сложнее всего?
          <select id="difficulty">
            <option value="">Не указывать</option>
            <option value="none">Трудностей не было</option>
            <option value="start">Приступить к работе</option>
            <option value="entry">Набрать формулу</option>
            <option value="edit">Внести правку</option>
            <option value="check">Проверить результат</option>
            <option value="other">Другое</option>
          </select>
        </label>
        ${result.completed ? '' : `<label>Почему остановились?
          <select id="reason">
            <option value="">Не указывать</option>
            <option value="stuck">Не получилось выполнить</option>
            <option value="declined">Не хочу продолжать задание</option>
            <option value="technical">Возникла техническая проблема</option>
            <option value="interrupted">Пришлось прерваться</option>
          </select>
        </label>`}
        ${local ? '' : count('manualActions', 'Действия в редакторе по счёту наблюдателя')}
      </div>
      <p class="aside">Запланированная правка не считается ошибкой. Сверка с образцом будет доступна после испытания.</p>
      <div class="tray">
        <button type="reset" class="stop">Очистить ответы</button>
        ${position === 1 ? '<button id="early" type="button">Закончить досрочно</button>' : ''}
        <button class="primary" type="submit" id="continue">${position === 1 ? 'Начать второе задание' : 'Перейти к сверке'}</button>
      </div>
    </form>`);
  if ($('early')) $('early').onclick = () => {
    if ($('questions').reportValidity()) save(false);
  };
  $('questions').onsubmit = event => {
    event.preventDefault();
    save(true);
  };
  function save(proceed) {
    result.effort = Number(new FormData($('questions')).get('effort')) || null;
    result.errors = number('errors');
    result.helpRequests = number('requests');
    result.helpReceived = $('assistance').value ? $('assistance').value === 'yes' : null;
    result.difficulty = $('difficulty').value || null;
    result.stopReason = $('reason')?.value || null;
    result.manualActions = local ? null : number('manualActions');
    finish(proceed);
  }
}

function verification(row, stage) {
  const first = stage === 'first';
  if (first ? row.firstMs === null : !row.completed) return 'Нет результата';
  if (builtIn(row.method)) return row[stage + 'Correct'] ? 'Совпадает' : 'Совпадение не подтверждено';
  return `<select id="${stage}" aria-label="${first ? 'Набор' : 'Правка'} · Ручная сверка">
    <option value="">Не проверено</option>
    <option value="observer.yes">Наблюдатель · совпадает</option>
    <option value="observer.no">Наблюдатель · есть отличия</option>
    <option value="self.yes">Моя оценка · совпадает</option>
    <option value="self.no">Моя оценка · есть отличия</option>
  </select>`;
}

const seconds = ms => (ms / 1000).toFixed(2).replace('.', ',') + ' с';

function resultCard(row, index) {
  const { method, variant, firstMs, elapsedMs, completed, actions } = row;
  return `
    <section class="result">
      <h2>${index + 1}. ${methods[method]} · ${variant}</h2>
      <p>${firstMs === null ? 'Набор не завершён' : 'До отметки «Формула готова» ' + seconds(firstMs)} ·
        ${completed ? 'Всего' : 'До остановки'} ${seconds(elapsedMs)}</p>
      <p class="aside">${actions
        ? `Автоматическая сверка. В редакторе зафиксировано нажатий клавиш — ${actions.keys}, кликов и касаний — ${actions.pointers}, переходов фокуса — ${actions.focus}.`
        : 'Ручная сверка. Если вы не видели результат, оставьте «Не проверено».'}</p>
      <div class="checks">${['first', 'final'].map(stage =>
        `<div><b>${stage === 'first' ? 'Набор' : 'После правки'}</b>
          ${sample(variant, stage === 'final')}${verification(row, stage)}</div>`).join('')}
      </div>
    </section>`;
}

export function review(screen, session) {
  const manual = session.tasks.find(row => !builtIn(row.method));
  screen(`
    <div class="phase">Испытание окончено · ${session.tasks.length} из 2</div>
    <h1>Сверьте результаты</h1>
    <p>Корень охватывает всю сумму в числителе. При правке меняется только цифра в знаменателе. ${manual ? 'В другом редакторе сравните записи с образцами и проверьте, что формула осталась редактируемой.' : 'Образцы ниже показывают, как должна выглядеть формула до и после правки.'}</p>
    ${session.tasks.map(resultCard).join('')}
    <details>
      <summary>Посмотреть журнал JSON</summary>
      <pre id="preview"></pre>
    </details>
    <p class="aside">Файл сохранится на этом устройстве только по вашей команде. Вы сами решаете, передавать ли его организатору.</p>
    <div class="tray">
      <button id="discard" class="stop">Удалить ответы и выйти</button>
      <button id="download" class="primary">Скачать JSON</button>
    </div>`);

  function refresh() {
    if (manual) {
      for (const stage of ['first', 'final']) {
        const [who, verdict] = ($(stage)?.value || '').split('.');
        manual[stage + 'CheckedBy'] = who || null;
        manual[stage + 'Correct'] = verdict ? verdict === 'yes' : null;
      }
    }
    $('preview').textContent = JSON.stringify(session, null, 2);
  }
  for (const select of document.querySelectorAll('.checks select')) select.onchange = refresh;
  refresh();
  $('discard').onclick = () => $('leave').click();
  $('download').onclick = () => {
    refresh();
    const link = document.createElement('a');
    link.download = 'formulaweave-study.json';
    link.href = URL.createObjectURL(new Blob([$('preview').textContent], { type: 'application/json' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    $('leave').textContent = 'Закрыть испытание';
  };
}
