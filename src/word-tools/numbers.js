import { el } from '../docx/panel-view.js';
import { expression, position, title } from '../docx/results.js';
import { count } from '../docx/vocabulary.js';
import { numberingPlan } from './index.js';
import { linkRow } from './view.js';

export function setupNumbers({ $ }, tools, { commit, go }) {
  let scan = null;
  let chosen = null;
  let proposed = null;
  let draft;
  let blocked = '';

  function restore() {
    if (!scan) return;
    const [source, separator, align] = scan.numbering.scheme.split('.');
    $('mode').value = source === 'continuous' ? 'continuous' : 'chapter';
    $('source').value = source === 'continuous' ? 'h1' : source;
    $('separator').value = separator;
    $('align').value = align;
    preview();
  }

  function preview() {
    if (!scan) return;
    const n = scan.numbering;
    const continuous = $('mode').value === 'continuous';
    $('source').disabled = $('separator').disabled = continuous;
    const scheme = (continuous ? 'continuous.dot' : $('source').value + '.' + $('separator').value) +
      '.' + $('align').value;
    const plan = numberingPlan(scan, scheme);
    draft = plan.changed ? scheme : undefined;
    const pending = draft && n.targets.length ? 'Чтобы применить схему, нажмите «Обновить номера».' : '';
    blocked = plan.problem || (pending && n.updateError) || pending;
    const sample = plan.sample.map(v => '(' + v + ')').join(', ');
    $('sample').textContent = [
      sample ? 'Образец ' + sample + '.' :
        !plan.problem && ('Пример формата ' + (continuous ? '(1)' : $('separator').value === 'dot' ? '(1.1)' : '(1-1)') + '.'),
      !continuous && 'Глава — порядковый номер видимого заголовка выбранного уровня.',
      'В строке номер всегда справа.',
      blocked,
    ].filter(Boolean).join(' ');
    $('revert').disabled = !draft;
    $('update').disabled = !n.targets.length || !!n.updateError || !!plan.problem;
    placement(plan);
    choose(chosen);
  }

  for (const id of ['mode', 'source', 'separator', 'align']) $(id).onchange = preview;
  $('revert').onclick = () => {
    restore();
    $('mode').focus();
  };

  function choose(target) {
    chosen = target;
    const { targets, linkError } = scan.numbering;
    const value = chosen && !blocked ? ' (' + chosen.expected + ')' : '';
    $('link').textContent = 'Вставить ссылку' + value;
    $('link-hint').textContent = !targets.length ? 'Сначала добавьте номер FormulaWeave в открытом документе.' :
      blocked || linkError || (chosen ? 'В позиции курсора появится ссылка' + value + '. Цель — ' + position(chosen.item).toLowerCase() + '.' :
        'Выберите уравнение. Ссылка встанет в текущую позицию курсора.');
    $('link').disabled = !chosen || !!linkError || !!blocked;
  }

  function placement(plan) {
    const n = scan.numbering;
    const { item } = plan;
    proposed = blocked ? null : plan.proposed;
    $('selected').textContent = item ? 'Выделение в Word · ' + position(item).toLowerCase() :
      n.linkError ? 'Формула не выбрана' : 'Курсор в тексте Word';
    $('position').textContent = plan.addError || blocked || plan.location;
    $('number').textContent = proposed ? 'Добавить номер (' + proposed + ')' : 'Добавить номер';
    const sample = $('placement');
    sample.hidden = !item?.omml;
    sample.className = (n.placement || '') + ' ' + $('align').value;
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
    $('number').disabled = !proposed;
  }

  function load(data) {
    scan = data;
    chosen = null;
    const n = data.numbering;
    const stats = [count(n.targets.length, 'номер', 'номера', 'номеров'),
      count(n.references, 'ссылка', 'ссылки', 'ссылок')];
    if (n.stale) stats.push('Нужно обновить — ' + n.stale);
    $('stale').textContent = n.updateError || stats.join(' · ');
    const list = $('targets');
    list.replaceChildren(...n.targets.map(target => linkRow(target, null, choose, go)));
    if (!n.targets.length) {
      list.append(el('p', 'wt-empty', 'Здесь появятся пронумерованные формулы. Номера, введённые вручную, сохранятся.'));
    }
    restore();
  }

  $('number').onclick = () => {
    if (!scan || !proposed || $('number').disabled) return;
    const number = proposed, scheme = draft;
    commit(() => tools.number(scheme), () => 'Добавлен номер (' + number + ')');
  };
  $('update').onclick = () => {
    if (!scan || $('update').disabled) return;
    const scheme = draft;
    commit(() => tools.update(scheme), result => result.changed ? 'Номера и ссылки обновлены' : 'Все номера и ссылки актуальны');
  };
  $('link').onclick = () => {
    if (!scan || !chosen || $('link').disabled) return;
    const target = chosen;
    commit(() => tools.reference(target), () => 'Вставлена ссылка (' + target.expected + ')');
  };

  function clear() {
    scan = chosen = proposed = null;
    for (const id of ['sample', 'placement', 'position', 'selected', 'stale', 'targets', 'link-hint']) $(id).replaceChildren();
    $('link').textContent = 'Вставить ссылку';
    $('number').textContent = 'Добавить номер';
    draft = undefined;
    blocked = '';
    $('revert').disabled = $('number').disabled = $('link').disabled = $('update').disabled = true;
  }
  return { load, clear };
}
