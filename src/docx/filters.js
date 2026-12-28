import { options } from './panel-view.js';

export function setupFilters({ panel, $, fields }, changed, replacement) {
  let mode = 'symbol';
  const values = {};
  const filters = $('filters');
  const color = $('color');
  const key = 'formulaweave.docx.color';
  let saved = '';
  function sample() {
    $('restore').hidden = !saved;
    $('restore').textContent = 'Взять ' + saved;
    $('sample').textContent = 'Выбран ' + color.value.toUpperCase();
  }
  try {
    const value = localStorage.getItem(key);
    if (/^#[0-9a-f]{6}$/i.test(value)) saved = value.toUpperCase();
  } catch { /* Хранилище отключено. */ }
  $('remember').onclick = () => {
    try {
      localStorage.setItem(key, color.value.toUpperCase());
      saved = color.value.toUpperCase();
      sample();
      $('sample').textContent = 'В браузере сохранён только цвет ' + saved;
    } catch {
      $('sample').textContent = 'Не удалось сохранить образец в браузере.';
    }
  };
  $('restore').onclick = () => {
    color.value = saved;
    sample();
    changed();
  };
  function setMode(value) {
    mode = value;
    for (const button of panel.querySelectorAll('button[data-mode]'))
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    filters.dataset.mode = mode;
    const style = mode === 'style';
    $('style').hidden = !style;
    fields.find.closest('.dw-pair').hidden = fields.role.closest('label').hidden =
      fields.within.parentElement.hidden = $('advanced').hidden = style;
    const place = fields.place.closest('label');
    if (style) fields.sectionId.closest('label').after(place);
    else fields.kind.closest('label').after(place);
    sample();
    $('find-label').textContent = mode === 'symbol' ? 'Найти' : mode === 'text' ? 'Часть текста' : 'Выражение';
    $('role-title').textContent = mode === 'symbol' ? 'Роль символа' : 'Позиция в формуле';
    fields.replace.parentElement.hidden = mode !== 'symbol';
    fields.format.closest('label').hidden = mode !== 'fragment';
    fields.similar.parentElement.hidden = fields.includeSkipped.parentElement.hidden = mode !== 'symbol';
    fields.find.placeholder = mode === 'symbol' ? 'T' : mode === 'text' ? 'Например, x+1' : 'Например, sqrt(x+1)';
    fields.replace.placeholder = 'τ';
    fields.find.maxLength = mode === 'symbol' ? 8 : 8192;
    fields.replace.maxLength = 8;
    if (mode !== 'text' && fields.kind.value !== 'formula') fields.kind.value = 'formula';
  }

  function reset(example = false, kind = 'formula') {
    fold(false);
    filters.reset();
    if (saved) color.value = saved;
    for (const key of Object.keys(values)) delete values[key];
    fields.kind.value = kind;
    setMode(kind === 'formula' ? 'symbol' : 'text');
    $('advanced').open = kind !== 'formula';
    if (example) {
      fields.find.value = 'T';
      fields.replace.value = 'τ';
      fields.sectionId.selectedIndex = 1;
      fields.role.value = 'denominator';
    }
    changed();
  }

  filters.onsubmit = event => event.preventDefault();
  function fold(collapsed) {
    filters.classList.toggle('dw-folded', collapsed);
    $('fold').textContent = collapsed ? 'Раскрыть' : 'Свернуть';
    $('fold').setAttribute('aria-expanded', String(!collapsed));
  }
  $('fold').onclick = () => fold(!filters.classList.contains('dw-folded'));
  filters.oninput = event => {
    if (event.isComposing) return;
    if (event.target === color) sample();
    if (event.target === fields.replace) return replacement();
    if (event.target === fields.kind && fields.kind.value !== 'formula') {
      fields.role.value = fields.shape.value = fields.number.value = fields.ordinal.value = '';
      if (mode !== 'text') {
        values[mode] = fields.find.value;
        setMode('text');
        fields.find.value = '';
      }
    }
    changed();
  };
  filters.oncompositionend = () => changed();
  for (const button of panel.querySelectorAll('button[data-mode]')) button.onclick = () => {
    values[mode] = fields.find.value;
    setMode(button.dataset.mode);
    fields.find.value = values[mode] ?? '';
    changed();
    (mode === 'style' ? color : fields.find).focus();
  };
  $('reset').onclick = () => reset();
  return {
    load(sections, example) {
      options(fields.sectionId, 'Все разделы', Object.fromEntries(sections.map(s =>
        [s.id, `${s.title} · с абзаца ${s.paragraph}`])));
      reset(example);
    },
    reset, fold,
    query() {
      const q = Object.fromEntries(new FormData(filters));
      if (!['table', 'textbox'].includes(q.place)) {
        q.story = q.place;
        delete q.place;
      }
      if (mode === 'style') return {
        style: color.value.toUpperCase(), sectionId: q.sectionId, kind: 'formula',
        ...(q.place ? { place: q.place } : { story: q.story }),
      };
      q[mode] = q.find.trim();
      const active = ['place', 'shape', 'number', 'ordinal', 'similar', 'includeSkipped'].filter(k =>
        k in q && q[k] || k === 'place' && q.story).length + (q.kind !== 'formula' ? 1 : 0);
      $('advanced').querySelector('summary span').textContent = 'Другие фильтры' + (active ? ` · ${active}` : '');
      return q;
    },
  };
}
