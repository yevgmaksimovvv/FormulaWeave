import { el, glyph, options } from '../docx/panel-view.js';
import { comparison, expression, position, title } from '../docx/results.js';
import { count, roles, shapes } from '../docx/vocabulary.js';

const paths = {
  refresh: 'M20 5v6h-6m6 0a8 8 0 0 0-14-4M4 19v-6h6m-6 0a8 8 0 0 0 14 4',
  goto: 'M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5M13 3h8v8m0-8L10 14',
};
function icon(name) {
  return `<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}

const select = (name, label) => `<label class="dw-field">${label}<span>
  <select name="${name}" id="wt-${name}"></select>${glyph('menu')}</span></label>`;
const warning = '<span class="wt-original">Изменится оригинал</span>';

export function makeView(editor) {
  const panel = editor.addPanel({ id: 'word-tools', label: 'В Word' });
  // Only fixed controls and local icons. Content from Word goes through
  // textContent, Option or the editor's XML → tree → MathML renderer.
  panel.innerHTML = `
    <div class="wt-title">
      <h1>Формулы в Word</h1>
      <button id="wt-refresh" title="Прочитать активный документ и текущее выделение Word">${icon('refresh')}Обновить</button>
    </div>
    <div class="paper">
      <div id="wt-state" hidden>
        <div id="wt-outcome" role="status" aria-atomic="true"></div>
        <p id="wt-failure" role="alert" hidden></p>
        <button id="wt-next" aria-describedby="wt-outcome wt-failure" hidden>Обновить список</button>
        <p id="wt-advice"></p>
      </div>
      <div id="wt-work" hidden>
        <div class="wt-head">
          <div class="wt-file">
            <span class="dw-fileicon">${glyph('file')}</span>
            <div><h2 id="wt-name" dir="auto"></h2><span id="wt-stats"></span></div>
          </div>
          <div class="tabs" role="tablist" aria-label="Работа в открытом документе">
            <button role="tab" id="wt-search-tab" aria-selected="true" aria-controls="wt-search">Поиск и замена</button>
            <button role="tab" id="wt-numbers-tab" aria-selected="false" aria-controls="wt-numbers" tabindex="-1">Номера и ссылки</button>
          </div>
        </div>
        <div id="wt-main">
          <section id="wt-search" class="wt-grid" role="tabpanel" aria-labelledby="wt-search-tab">
            <aside aria-label="Условия поиска в Word">
              <div class="wt-side-title">
                <h3>Условия поиска</h3>
                <button id="wt-fold" aria-controls="wt-filters" aria-expanded="true">Свернуть</button>
                <button id="wt-reset" title="Сбросить условия поиска" aria-label="Сбросить условия поиска">${glyph('reset')}</button>
              </div>
              <form id="wt-filters" autocomplete="off" aria-label="Фильтры открытого документа">
                <div class="dw-pair">
                  <label class="dw-field">Найти<input name="symbol" id="wt-symbol" placeholder="T" maxlength="8" spellcheck="false"></label>
                  <span class="dw-swap">${glyph('arrow')}</span>
                  <label class="dw-field">Заменить на<input name="replace" id="wt-replace" placeholder="τ" maxlength="8" spellcheck="false"></label>
                </div>
                ${select('sectionId', 'Раздел')}
                <small id="wt-section-start" hidden></small>
                ${select('role', 'Роль символа')}
                ${select('place', 'Расположение')}
                <details id="wt-extra">
                  <summary>${glyph('filters')}Другие фильтры${glyph('menu')}</summary>
                  ${select('shape', 'Структура')}
                  <label class="dw-field">Номер формулы<input name="number" placeholder="Например, 3" maxlength="50"></label>
                  <label class="dw-tick"><input name="within" type="checkbox">Включая вложенные выражения</label>
                  <label class="dw-tick"><input name="includeSkipped" type="checkbox">Показать части слов и чисел</label>
                  <label class="dw-tick"><input name="similar" type="checkbox">Похожие начертания</label>
                </details>
              </form>
            </aside>
            <div class="wt-results">
              <div class="wt-summary">
                <h3 id="wt-count" aria-live="polite"></h3>
                <span id="wt-picked" role="status" hidden></span>
                <div id="wt-submit" class="wt-action">${warning}
                  <button class="primary" id="wt-apply" aria-describedby="wt-policy wt-problem wt-count" disabled>Применить замены</button>
                </div>
              </div>
              <p id="wt-hint" hidden></p>
              <p id="wt-problem" role="status" hidden></p>
              <div id="wt-page" hidden></div>
              <div class="wt-columns" id="wt-columns">
                <label><input id="wt-all" type="checkbox" aria-label="Выбрать все доступные совпадения на странице"><span>Все</span></label>
                <span>Расположение</span><span id="wt-before">До</span><span></span><span>После</span>
              </div>
              <div id="wt-rows"></div>
            </div>
          </section>
          <section id="wt-numbers" class="wt-grid" role="tabpanel" aria-labelledby="wt-numbers-tab" hidden>
            <aside aria-label="Нумерация формул в Word">
              <div class="wt-side-title"><h3>Номер формулы</h3></div>
              <div id="wt-num-controls">
                <p id="wt-selected"></p>
                <div id="wt-placement" hidden></div>
                <p id="wt-position"></p>
                <button class="primary" id="wt-number" aria-describedby="wt-position wt-sample wt-policy" disabled>Добавить номер</button>
                <div class="wt-format" role="group" aria-label="Схема нумерации документа">
                  ${select('mode', 'Нумерация')}
                  ${select('source', 'Уровень заголовка')}
                  ${select('separator', 'Разделитель')}
                  ${select('align', 'В отдельном абзаце')}
                  <p id="wt-sample" role="status" aria-atomic="true"></p>
                  <button id="wt-revert" disabled>Вернуть схему документа</button>
                </div>
                <div class="wt-renumber">
                  <button id="wt-update" aria-describedby="wt-stale wt-sample wt-policy" disabled>${icon('refresh')}Обновить номера</button>
                  <p id="wt-stale"></p>
                  ${warning}
                </div>
              </div>
            </aside>
            <div class="wt-results">
              <div class="wt-summary">
                <h3 id="wt-title-target">Цель ссылки</h3>
                <div class="wt-action">${warning}
                  <button class="primary" id="wt-link" aria-describedby="wt-link-hint wt-policy" disabled>Вставить ссылку</button>
                </div>
              </div>
              <p id="wt-link-hint" aria-live="polite"></p>
              <div id="wt-targets" role="radiogroup" aria-labelledby="wt-title-target"></div>
            </div>
          </section>
          <div id="wt-policy">${glyph('undo')}<span>Изменится открытый документ. <span id="wt-undo">Отменить всю группу</span> — <span class="wt-key"><kbd>Ctrl + Z</kbd> в Word.</span></span></div>
        </div>
        <details id="wt-skips" hidden><summary></summary><ul></ul></details>
      </div>
    </div>`;
  const $ = id => panel.querySelector('#wt-' + id);
  $('mode').replaceChildren(new Option('Сквозная', 'continuous'), new Option('По главам', 'chapter'));
  $('source').replaceChildren(new Option('Заголовок 1', 'h1'), new Option('Заголовок 2', 'h2'));
  $('separator').replaceChildren(new Option('Точка', 'dot'), new Option('Дефис', 'dash'));
  $('align').replaceChildren(new Option('Справа', 'right'), new Option('Слева', 'left'));
  options($('role'), 'Любая роль', roles);
  options($('shape'), 'Любая структура', shapes);
  options($('place'), 'Везде', { main: 'Вне таблиц', table: 'В таблицах' });
  function message(id, text = '') {
    $(id).textContent = text;
    $(id).hidden = !text;
  }
  return { panel, $, message };
}

function location(item, caption = title(item)) {
  const where = el('span', 'wt-where');
  where.append(el('strong', '', caption), el('small', '', position(item)));
  where.title = item.context;
  return where;
}

function jump(item, go) {
  const action = el('button', 'wt-jump');
  action.innerHTML = icon('goto');
  action.title = 'Перейти к формуле в Word';
  action.setAttribute('aria-label', [action.title, title(item), position(item)].join('. '));
  action.onclick = () => go(item);
  return action;
}

function pick(entries, selected, toggle, text, key) {
  const box = el('input');
  box.type = 'checkbox';
  box.dataset.choice = key;
  box.setAttribute('aria-label', text);
  const available = entries.filter(row => row.canReplace);
  const n = available.filter(row => selected.has(row.id)).length;
  box.checked = n > 0 && n === available.length;
  box.indeterminate = n > 0 && !box.checked;
  box.disabled = !available.length;
  box.onchange = () => toggle(available, box.checked);
  return box;
}

export function matchRow(group, { batch, selected, toggle, go }) {
  const item = group[0].item;
  const row = el('div', 'wt-row');
  row.dataset.id = item.id;
  const choice = el(batch ? 'label' : 'span', 'wt-choice');
  if (batch) {
    const box = pick(group, selected, toggle, ['Выбрать', title(item), position(item)].join('. '), item.id);
    const wrap = el('span', 'wt-box');
    wrap.append(box);
    choice.append(wrap);
  }
  choice.append(location(item));
  row.append(choice);
  row.append(expression(item, 'В Word'));
  if (batch) row.append(el('span', 'dw-arrow'), el('span', 'dw-unchanged',
    group.some(hit => selected.has(hit.id)) ? 'Нет предпросмотра' : 'Без изменений'));
  row.append(jump(item, go));
  if (batch && group.length > 1) {
    const list = el('div', 'wt-occurrences');
    for (const [i, hit] of group.entries()) {
      const label = el('label', 'dw-tick');
      const text = 'Вхождение ' + (i + 1) + ' · ' + (roles[hit.role] ?? hit.matched);
      label.append(pick([hit], selected, toggle, text + '. ' + title(item), hit.id), text);
      list.append(label);
    }
    row.append(list);
  }
  const reasons = batch ? group.map(hit => hit.readOnly) : [item.readOnly];
  const note = [...new Set(reasons.filter(Boolean))].join(' ');
  if (note) row.append(el('p', 'dw-restriction', note));
  return row;
}

// A reply can arrive while a reader is scrolling the equation. Keep the
// original focusable container, including its scroll position, in the DOM.
export function showComparison(row, change) {
  const [before, arrow, after] = comparison(change);
  const box = row.querySelector('.dw-math');
  const { scrollLeft, scrollTop } = box;
  box.replaceChildren(...before.childNodes);
  row.querySelector('.dw-arrow').replaceWith(arrow);
  row.querySelector('.dw-unchanged').replaceWith(after);
  box.scrollLeft = scrollLeft;
  box.scrollTop = scrollTop;
  return !row.querySelector('.dw-unavailable');
}

export function linkRow(target, selected, choose, go) {
  const { item } = target;
  const row = el('div', 'wt-target');
  const label = el('label', 'wt-choice');
  const radio = el('input');
  radio.type = 'radio';
  radio.name = 'wt-reference';
  radio.value = item.id;
  radio.checked = selected === target;
  radio.onchange = () => choose(target);
  const caption = target.number === target.expected ? title(item) :
    'Номер (' + target.number + ') → (' + target.expected + ')';
  const wrap = el('span', 'wt-box');
  wrap.append(radio);
  label.append(wrap, location(item, caption), expression(item, 'Цель ссылки'));
  row.append(label, jump(item, go));
  return row;
}

export function showSkips(box, scan) {
  const missing = scan.items.filter(item => !item.omml);
  const notes = missing.map(item => position(item) + '. ' + item.readOnly);
  if (scan.pictures) notes.push(count(scan.pictures, 'рисунок', 'рисунка', 'рисунков') + '. Формулы на изображениях пропущены.');
  if (scan.embedded) notes.push('Объектов OLE — ' + scan.embedded + '. У них нет редактируемой структуры Office Math.');
  box.hidden = !notes.length;
  box.open = false;
  box.querySelector('summary').textContent = 'Пропущенные объекты · ' + (missing.length + scan.pictures + scan.embedded);
  box.querySelector('ul').replaceChildren(...notes.map(note => el('li', '', note)));
}
