import { mark } from '../src/ui/icons.js';
import { methods } from './tasks.js';
import { readRecords, maxFiles, maxBytes } from './records.js';
import { summarize } from './aggregate.js';

const $ = id => document.getElementById(id);
const frequency = {
  first: 'впервые', occasionally: 'реже раза в неделю', weekly: 'каждую неделю или чаще', null: 'нет ответа',
};
const prior = { none: 'первый запуск', tried: 'уже пробовали', regular: 'регулярная работа', null: 'нет ответа' };
const sources = {
  auto: 'Автоматически', observer: 'Наблюдатель', self: 'Самооценка',
  none: 'Нет результата', unknown: 'Без проверки',
};
const reasons = {
  single: 'Записано только одно задание', incomplete: 'Есть незавершённое задание',
  unverified: 'Нет проверки хотя бы одного результата', incorrect: 'Есть несовпадение с образцом',
  helped: 'Участнику помогали', unknownHelp: 'Нет ответа о помощи',
  mixedChecks: 'Набор и правку проверяли по-разному', unspecifiedMethod: 'Редактор сравнения не указан',
};
const seconds = ms => (ms / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 4, signDisplay: 'exceptZero' }) + ' с';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function numbers(entries) {
  const list = element('dl');
  for (const [label, value] of entries) {
    const item = element('div');
    item.append(element('dt', label), element('dd', value));
    list.append(item);
  }
  return list;
}

function attempts(row) {
  const box = element('section', undefined, 'attempt');
  box.append(
    element('h3', methods[row.method]),
    numbers([
      ['Начато', row.started], ['Завершено', row.completed],
      ['Пропущена проверка', row.unverified],
      ['Остановлено', row.stopped], ['Из них отказов', row.declined],
      ['С помощью', row.helped], ['Без помощи', row.unassisted],
      ['Нет ответа о помощи', row.unknownHelp],
    ]),
  );
  box.append(element('h4', 'Подтверждены оба этапа'));
  const checks = row.checks.map(item => {
    const [first, final] = item.check.split('/');
    const label = final ? `Набор — ${sources[first]}. Правка — ${sources[final]}.` : sources[first];
    return [label, `${item.correct} из ${item.started}`];
  });
  box.append(numbers(checks));
  return box;
}

function cohort(group) {
  const box = element('section', undefined, 'sheet cohort');
  const comparison = methods[group.comparison];
  box.append(
    element('h2', `FormulaWeave и ${comparison}`),
    element('p', `Ввод формул — ${frequency[group.experience]}. FormulaWeave — ${prior[group.prior]}.`),
    element('p', `Сессий в группе — ${group.sessions}. По порядкам 1–4 — ${group.orders.join(' · ')}.`, 'aside'),
  );
  const grid = element('div', undefined, 'attempts');
  for (const row of group.attempts) grid.append(attempts(row));
  box.append(grid, element('h3', 'Медиана разницы времени'));
  if (!group.medians.length) {
    box.append(element('p', 'Нет сопоставимых пар для расчёта.', 'aside'));
  } else {
    box.append(element('p', `Из времени FormulaWeave вычтено время работы в ${comparison}. Минус означает, что в FormulaWeave понадобилось меньше времени. В расчёт входят только верные попытки, для которых участник отметил отсутствие помощи.`, 'aside'));
    for (const row of group.medians) {
      const pair = element('div', undefined, 'pair');
      pair.append(element('h4', `${comparison} · ${sources[row.check]}`), numbers([
        ['Пар из сессий группы', `${row.pairs} из ${group.sessions}`],
        ['До отметки «Формула готова»', seconds(row.firstDeltaMs)],
        ['До завершения', seconds(row.elapsedDeltaMs)],
      ]));
      box.append(pair);
    }
  }
  const excluded = Object.entries(group.excluded).filter(([, n]) => n);
  if (excluded.length) {
    const details = element('details');
    details.open = group.medians.length === 0;
    details.append(element('summary', 'Почему сессии не вошли в расчёт времени'),
      numbers(excluded.map(([reason, n]) => [reasons[reason], n])));
    box.append(details);
  }
  return box;
}

let batch, summary, revision = 0;
function reset() {
  revision++;
  batch = summary = null;
  $('files').value = $('order').value = '';
  $('filters').hidden = $('description').hidden = $('reset').hidden = true;
  $('groups').replaceChildren();
  $('warnings').replaceChildren();
  $('statusLine').textContent = 'Журналы пока не выбраны.';
}

function render() {
  summary = summarize(batch, Number($('order').value) || null);
  const { accepted, sessions, groups, input } = summary;
  $('statusLine').textContent = `Выбрано файлов — ${input.selected}. Принято сессий — ${accepted}.`
    + (summary.order ? ` В этом порядке — ${sessions}.` : '');
  $('filters').hidden = $('description').hidden = !accepted;
  $('export').disabled = !sessions;
  $('groups').replaceChildren(...groups.map(cohort));
}

async function loadFiles() {
  const input = $('files');
  if (!input.files.length) return;
  const tooMany = input.files.length > maxFiles;
  const files = tooMany ? [] : Array.from(input.files);
  reset();
  $('reset').hidden = false;
  if (tooMany) {
    $('statusLine').textContent = 'Сводка не составлена.';
    $('warnings').textContent = `Выбрано более ${maxFiles} файлов. Журналы не прочитаны. Выберите меньший набор.`;
    return;
  }
  $('statusLine').textContent = 'Проверяем журналы…';
  const current = revision;
  const loaded = await readRecords(files, () => current !== revision);
  if (current !== revision) return;
  batch = loaded;
  const { duplicates, oversized, invalid, unreadable } = batch.input;
  const warn = message => $('warnings').append(element('p', message));
  if (duplicates) warn(`Обнаружены одинаковые журналы. Исключено повторов — ${duplicates}. Каждая совпадающая запись учтена один раз. Сверьте исходный набор. Разные сессии тоже могут совпасть.`);
  if (oversized) warn(`Превышен размер файла. Пропущено — ${oversized}.`);
  if (invalid) warn(`Неверный формат или противоречивые данные. Пропущено — ${invalid}.`);
  if (unreadable) warn(`Не удалось прочитать файлов — ${unreadable}.`);
  render();
}

document.querySelector('.brand').insertAdjacentHTML('afterbegin', mark);
$('limits').textContent = `До ${maxFiles} файлов, до ${maxBytes / 1024} КиБ каждый`;
$('choose').onclick = () => $('files').click();
$('files').onchange = loadFiles;
$('order').onchange = render;
$('reset').onclick = () => { reset(); $('choose').focus(); };
window.addEventListener('pagehide', reset);
$('export').onclick = () => {
  if (!summary?.sessions) return;
  const blob = new Blob([JSON.stringify(summary, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'formulaweave-summary.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
