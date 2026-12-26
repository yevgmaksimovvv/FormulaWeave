import { mark } from '../src/ui/icons.js';
import { builtIn, methods, schedule } from './tasks.js';
import { trial } from './trial.js';
import { questionnaire, review } from './survey.js';

const $ = id => document.getElementById(id);
let session, dispose;
document.querySelector('.brand').insertAdjacentHTML('afterbegin', mark);

function screen(content) {
  $('study').style.visibility = '';
  $('study').innerHTML = `<section class="sheet">${content}</section>`;
  const title = document.querySelector('#study h1');
  title.tabIndex = -1;
  title.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function leave() {
  dispose?.();
  session = dispose = null;
  $('leave').hidden = true;
  screen(`<h1>Испытание закрыто</h1>
    <p>Ответы удалены из этой вкладки. Если вы уже скачали файл, он останется на устройстве.</p>
    <button class="secondary-button" id="restart">К началу</button>`);
  $('restart').onclick = welcome;
}
$('leave').onclick = leave;
window.addEventListener('pagehide', leave);

function welcome() {
  screen(`
    <div class="phase">Добровольное испытание</div>
    <h1>Как вы набираете формулы?</h1>
    <p>Сравним два способа ввода. В каждом редакторе вам предстоит набрать учебную формулу и внести правку. Можно отказаться, прервать задание или выйти без сохранения.</p>
    <h2>Что будет записано</h2>
    <p>Страница учитывает время, отмечает совпадение с образцом и считает нажатия и переходы фокуса во встроенных редакторах. Вопросы об опыте, ошибках и помощи можно пропустить.</p>
    <p>Вводите только учебные примеры. Тексты формул, нажатые клавиши и имена в журнал не попадут. Страница работает без сети. Ответы хранятся в этой вкладке, пока вы не выйдете.</p>
    <p>В конце можно просмотреть и скачать обезличенный журнал. Страница никому его не отправляет.</p>
    <div class="tray">
      <button id="decline" class="stop">Отказаться</button>
      <button id="agree" class="primary">Даю согласие на участие</button>
    </div>`);
  $('decline').onclick = leave;
  $('agree').onclick = setup;
}

function setup() {
  $('leave').hidden = false;
  $('leave').textContent = 'Выйти без сохранения';
  screen(`
    <div class="phase">Подготовка · Без таймера</div>
    <h1>Выберите условия испытания</h1>
    <form id="setup" autocomplete="off">
      <div class="questions">
        <label>Как часто вы набираете формулы?
          <select id="experience">
            <option value="">Не указывать</option>
            <option value="first">Это первый раз</option>
            <option value="occasionally">Реже раза в неделю</option>
            <option value="weekly">Каждую неделю или чаще</option>
          </select>
        </label>
        <label>Опыт работы с FormulaWeave
          <select id="prior">
            <option value="">Не указывать</option>
            <option value="none">Впервые вижу редактор</option>
            <option value="tried">Уже пробовал(а)</option>
            <option value="regular">Регулярно пользуюсь</option>
          </select>
        </label>
        <label>С чем сравнить FormulaWeave
          <select id="comparison">
            <option value="mathlive">MathLive на этой странице</option>
            <option value="word">Word на компьютере</option>
            <option value="docs">Google Документы без сети</option>
            <option value="other">Другой локальный редактор</option>
          </select>
        </label>
        <label>Порядок заданий
          <select id="order">
            <option value="1">1 · Сначала FormulaWeave, A</option>
            <option value="2">2 · Сначала другой способ, A</option>
            <option value="3">3 · Сначала FormulaWeave, B</option>
            <option value="4">4 · Сначала другой способ, B</option>
          </select>
        </label>
      </div>
      <p>Если вам не назначили порядок, оставьте первый. Таймер запустится с появлением задания. Когда закончите набор, нажмите «Формула готова». После этого появится правка.</p>
      <p class="notice" id="outside" hidden>До начала откройте пустой учебный документ без сети и синхронизации. Если это невозможно, выберите MathLive. Страница не управляет другими программами и не видит их содержимого.</p>
      <div class="tray"><span id="sequence" aria-live="polite"></span>
        <button id="start" type="submit" class="primary">Начать первое задание</button>
      </div>
    </form>`);
  const order = () => Number($('order').value);
  const plan = () => schedule(order(), $('comparison').value);
  function refresh() {
    $('outside').hidden = builtIn($('comparison').value);
    $('sequence').textContent = plan().map(step => methods[step.method]).join(' → ');
  }
  $('setup').onchange = refresh;
  refresh();
  $('setup').onsubmit = event => {
    event.preventDefault();
    session = {
      version: 1, experience: $('experience').value || null, prior: $('prior').value || null,
      comparison: $('comparison').value, order: order(), tasks: [],
    };
    next(plan());
  };
}

function next(plan) {
  const index = session.tasks.length;
  dispose = trial(plan[index], index + 1, result => {
    dispose = null;
    questionnaire(screen, result, index + 1, proceed => {
      session.tasks.push(result);
      if (proceed && session.tasks.length < 2) next(plan);
      else review(screen, session);
    });
  });
}

welcome();
