import { icon } from '../ui/icons.js';
import { formats } from '../ui/model.js';
import { shapes, roles, kinds, places } from './vocabulary.js';

const strokes = {
  file: 'M6 2h8l5 5v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Zm7 0v6h6M8 12h8m-8 4h6',
  folder: 'M3 19V5a1 1 0 0 1 1-1h5l2 3h7a1 1 0 0 1 1 1v2m-16 9 3-9h16l-3 9H3Z',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4',
  filters: 'M4 6h5m5 0h6M4 12h10m5 0h1M4 18h3m5 0h8M9 4v4m5 2v4m-7 2v4',
  edit: 'M5 15 16 4a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L9 19l-5 1ZM14 6l4 4',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  reset: 'M4 11a8 8 0 1 1 1 5M4 5v6h6',
};
export function glyph(name) {
  if (!Object.hasOwn(strokes, name)) return icon(name);
  return `<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${strokes[name]}"/></svg>`;
}

export function el(tag, className = '', text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const select = (name, title) => `<label class="dw-field">${title}<span>
  <select name="${name}"></select>${glyph('menu')}</span></label>`;
const tick = (name, title) => `<label class="dw-tick"><input name="${name}" type="checkbox">${title}</label>`;
const action = (id, name, title) => `<button type="button" id="dw-${id}" aria-label="${title}" title="${title}">${glyph(name)}</button>`;

export function options(select, initial, mapping) {
  select.replaceChildren(new Option(initial, ''));
  for (const [value, label] of Object.entries(mapping)) select.add(new Option(label, value));
}

// Only local controls, icons and labels are templated. File names, source text
// and warnings are always assigned through textContent or native Option.
export function createPanel(editor) {
  const panel = editor.addPanel({ id: 'docx', label: 'Документ' });
  panel.innerHTML = `
    <div class="dw-title">
      <h1>Формулы в документе</h1>
      <div class="dw-buttons">
        <button id="dw-single" hidden>${glyph('file')}Формула из редактора</button>
        <div class="dw-history" id="dw-history">
          ${action('undo', 'undo', 'Отменить правку документа')}
          ${action('redo', 'redo', 'Повторить правку документа')}
          <span class="divider"></span>
        </div>
        <input type="file" id="dw-file" accept=".docx" hidden>
        <button id="dw-open">${glyph('folder')}Открыть DOCX</button>
        <button id="dw-save" aria-describedby="dw-name dw-copy" class="primary">${glyph('download')}Сохранить копию DOCX</button>
      </div>
    </div>
    <div id="dw-progress" hidden>
      <span role="status" id="dw-stage"></span>
      <button id="dw-stop" hidden>Отменить открытие</button>
    </div>
    <p id="dw-alert" class="dw-error" role="alert" hidden></p>
    <section id="dw-start" class="paper" aria-label="Выбор документа">
      <div class="dw-intro">
        <svg class="dw-art" aria-hidden="true" focusable="false" viewBox="0 0 200 116">
          <path fill="#efefff" d="M24 64C24 23 58 26 89 17S177 6 177 59s-50 37-77 44S24 103 24 64Z"/>
          <g stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="white">
            <path stroke="#574cd7" d="M71 10h42l18 18v70a6 6 0 0 1-6 6H71a6 6 0 0 1-6-6V16a6 6 0 0 1 6-6Z"/>
            <path stroke="#574cd7" fill="#e1deff" d="M113 10v18h18Z"/>
            <path stroke="#a9aed2" d="M78 26h23M78 37h34M78 88h38"/>
            <path stroke="#5146d8" d="M78 65h28M83 51l14 9M96 51l-13 9M84 70l5 8 11-9"/>
            <circle stroke="#078365" cx="133" cy="72" r="19"/>
            <path stroke="#078365" stroke-width="6" d="m148 86 13 13"/>
            <path stroke="#078365" d="m125 72 5 5 10-11"/>
          </g>
        </svg>
        <h2>Откройте файл DOCX</h2>
        <p>Перетащите документ сюда или выберите его на устройстве.<br>Вы сможете проверить каждую замену перед сохранением копии.</p>
        <button id="dw-pick" class="primary">${glyph('folder')}Выбрать файл</button>
        <button id="dw-demo">${glyph('book')}Открыть пример</button>
        <div class="dw-intro-note">${glyph('shield')}До 50 МиБ. Файл остаётся на устройстве.</div>
      </div>
    </section>
    <section id="dw-document" class="paper" aria-labelledby="dw-name" hidden>
      <div class="dw-filebar">
        <span class="dw-fileicon">${glyph('file')}</span>
        <h2 id="dw-name" dir="auto"></h2>
        <span id="dw-stats"></span>
        <button id="dw-example">${glyph('book')}Пример</button>
      </div>
      <details id="dw-skips" hidden><summary></summary><ul></ul></details>
      <p class="dw-warning" id="dw-reason" hidden></p>
      <div class="dw-diagnostics">
        <button type="button" id="dw-diagnose" aria-expanded="false" aria-controls="dw-report">Проверить номера и ссылки</button>
        <section id="dw-report" aria-label="Проверка номеров и ссылок" hidden>
          <p id="dw-report-summary" role="status" tabindex="-1"></p>
          <p>Проверка не меняет документ. Исключения действуют до следующей правки или открытия файла.</p>
          <button type="button" id="dw-restore-findings" hidden>Восстановить исключения</button>
          <div id="dw-findings"></div>
          <div id="dw-report-pages"></div>
        </section>
      </div>
      <div class="dw-body">
        <form id="dw-filters" aria-label="Поиск и замена">
          <div class="dw-heading">
            <h3>Поиск и замена</h3>
            <button type="button" id="dw-fold" aria-expanded="true">Свернуть</button>
            ${action('reset', 'reset', 'Сбросить фильтры')}
          </div>
          <div class="dw-mode" role="group" aria-label="Режим работы">
            <button type="button" data-mode="symbol" aria-pressed="true">Символ</button>
            <button type="button" data-mode="fragment" aria-pressed="false">Выражение</button>
            <button type="button" data-mode="text" aria-pressed="false">Текст</button>
            <button type="button" data-mode="style" aria-pressed="false">Оформление</button>
            <button type="button" data-mode="symbols" aria-pressed="false">Обозначения</button>
            <button type="button" data-mode="repeats" aria-pressed="false">Повторы</button>
          </div>
          <div id="dw-style" hidden>
            <label class="dw-field">Цвет символов
              <input type="color" id="dw-color" value="#2855a5" aria-describedby="dw-sample">
            </label>
            <p>Меняется только цвет символов. Начертание, индексы и структура сохраняются.</p>
            <button type="button" id="dw-remember">Сохранить образец</button>
            <button type="button" id="dw-restore" hidden></button>
            <p id="dw-sample" role="status"></p>
          </div>
          <div class="dw-pair">
            <label class="dw-field"><span id="dw-find-label">Найти</span><input name="find" autocomplete="off" spellcheck="false"></label>
            <span class="dw-swap">${glyph('arrow')}</span>
            <label class="dw-field">Заменить на<input name="replace" autocomplete="off" spellcheck="false"></label>
          </div>
          ${select('format', 'Формат выражения')}
          ${select('sectionId', 'Раздел')}
          ${select('role', '<span id="dw-role-title">Роль символа</span>')}
          ${select('notationGroup', 'Группа совпадений')}
          <p id="dw-rule" hidden></p>
          ${tick('within', 'Включая вложенные выражения')}
          <details id="dw-advanced">
            <summary>${glyph('filters')}<span>Другие фильтры</span>${glyph('menu')}</summary>
            ${select('kind', 'Тип объекта')}
            ${select('place', 'Расположение')}
            ${select('shape', 'Структура')}
            <label class="dw-field">Номер формулы<input name="number" placeholder="Например, 3" autocomplete="off"></label>
            <label class="dw-field">По порядку в файле<input name="ordinal" inputmode="numeric" placeholder="Например, 5" autocomplete="off"></label>
            ${tick('similar', 'Похожие начертания')}
            ${tick('includeSkipped', 'Вхождения в словах')}
          </details>
        </form>
        <section class="dw-results" aria-labelledby="dw-count">
          <div class="dw-summary">
            <h3 id="dw-count" aria-live="polite" aria-atomic="true"></h3>
            <button id="dw-apply" aria-describedby="dw-name dw-copy dw-hint" class="primary"></button>
            <button id="dw-continue" hidden>${glyph('reset')}К поиску</button>
          </div>
          <p id="dw-warning" class="dw-warning" role="status" hidden></p>
          <p id="dw-hint" class="dw-hint" hidden></p>
          <div id="dw-nav" class="dw-nav" role="group" aria-label="Навигация по результатам" hidden></div>
          <div id="dw-page" hidden></div>
          <div id="dw-columns" class="dw-columns">
            <label class="dw-tick"><input type="checkbox" id="dw-all" aria-label="Выбрать все доступные совпадения"><span>Все</span></label>
            <span>Расположение</span><span id="dw-first">До</span><span></span><span id="dw-second">После</span>
          </div>
          <div id="dw-rows"></div>
          <div id="dw-foot"></div>
        </section>
      </div>
    </section>
    <dialog id="dw-dialog" aria-labelledby="dw-dialog-title">
      <header><h2 id="dw-dialog-title"></h2>${action('cancel-x', 'close', 'Закрыть')}</header>
      <div id="dw-dialog-body"></div>
      <p class="dw-error" role="alert" id="dw-dialog-error" hidden></p>
      <div class="dw-dialog-actions">
        <button id="dw-cancel">Отмена</button>
        <button id="dw-confirm" class="primary"></button>
      </div>
    </dialog>`;
  const $ = id => panel.querySelector('#dw-' + id);
  const fields = $('filters').elements;
  options(fields.format, 'Авто', formats);
  options(fields.role, 'Любая роль', roles);
  options(fields.kind, 'Все объекты', kinds);
  fields.kind.value = 'formula';
  options(fields.place, 'Везде', places);
  options(fields.shape, 'Любая', shapes);
  fields.within.parentElement.title = 'Например, в знаменателе с индексом будут найдены и основание, и индекс.';
  $('single').title = 'Сохранить формулу редактора в отдельном DOCX';
  $('undo').title = 'Отменить правку документа (Ctrl + Z)';
  $('redo').title = 'Повторить правку документа (Ctrl + Y)';
  return { panel, $, fields };
}
