import { el } from '../docx/panel-view.js';
import { expression, position, title } from '../docx/results.js';
import { count } from '../docx/vocabulary.js';
import { linkRow } from './view.js';

export function setupNumbers({ $ }, tools, { commit, go }) {
  let scan = null;
  let chosen = null;
  let proposed = null;
  let blocked = false;

  function buttons() {
    const n = scan?.numbering;
    $('number').disabled = blocked || !proposed;
    $('link').disabled = blocked || !chosen || !!n?.linkError;
    $('update').disabled = blocked || !n?.targets.length || !!n.updateError;
  }

  function choose(target) {
    chosen = target;
    const { targets, linkError } = scan.numbering;
    const value = chosen ? ' (' + chosen.expected + ')' : '';
    $('link').textContent = 'Вставить ссылку' + value;
    $('link-hint').textContent = !targets.length ? 'Сначала добавьте номер FormulaWeave в открытом документе.' :
      linkError || (chosen ? 'В позиции курсора появится ссылка' + value + '. Цель — ' + position(chosen.item).toLowerCase() + '.' :
        'Выберите уравнение. Ссылка встанет в текущую позицию курсора.');
    buttons();
  }

  function load(data) {
    scan = data;
    const n = data.numbering;
    const item = data.items.find(row => row.id === n.selected);
    const next = item && !n.addError ? 1 + n.targets.filter(t => t.item.ordinal < item.ordinal).length : null;
    proposed = next ? String(next) : null;
    $('selected').textContent = item ? 'Выделение в Word · ' + position(item).toLowerCase() :
      n.linkError ? 'Формула не выбрана' : 'Курсор в тексте Word';
    $('position').textContent = n.addError || n.location;
    $('number').textContent = proposed ? 'Добавить номер (' + proposed + ')' : 'Добавить номер';
    const sample = $('placement');
    sample.hidden = !item?.omml;
    sample.className = n.placement || '';
    sample.replaceChildren();
    if (item?.omml) {
      const view = expression(item, title(item));
      sample.append(view);
      const value = item.number || proposed;
      if (value) sample.append(el('span', 'wt-print', '(' + value + ')'));
      if (!view.querySelector('math')) {
        proposed = null;
        $('position').textContent = 'Не удалось построить предпросмотр номера.';
      }
    }
    const stats = [count(n.targets.length, 'номер', 'номера', 'номеров'),
      count(n.references, 'ссылка', 'ссылки', 'ссылок')];
    if (n.stale) stats.push('Нужно обновить — ' + n.stale);
    $('stale').textContent = n.updateError || stats.join(' · ');
    const list = $('targets');
    list.replaceChildren(...n.targets.map(target => linkRow(target, null, choose, go)));
    if (!n.targets.length) {
      list.append(el('p', 'wt-empty', 'Здесь появятся пронумерованные формулы. Номера, введённые вручную, сохранятся.'));
    }
    choose(null);
  }

  $('number').onclick = () => {
    if (!scan || !proposed || blocked) return;
    const number = proposed;
    commit(() => tools.number(), () => 'Добавлен номер (' + number + ')');
  };
  $('update').onclick = () => {
    if (!scan || $('update').disabled) return;
    commit(() => tools.update(), result => result.changed ? 'Номера и ссылки обновлены' : 'Все номера и ссылки актуальны');
  };
  $('link').onclick = () => {
    if (!scan || !chosen || $('link').disabled) return;
    const target = chosen;
    commit(() => tools.reference(target), () => 'Вставлена ссылка (' + target.expected + ')');
  };

  function clear() {
    scan = chosen = proposed = null;
    for (const id of ['placement', 'position', 'selected', 'stale', 'targets', 'link-hint']) $(id).replaceChildren();
    $('link').textContent = 'Вставить ссылку';
    $('number').textContent = 'Добавить номер';
    buttons();
  }
  return { load, clear, block(value) { blocked = value; buttons(); } };
}
