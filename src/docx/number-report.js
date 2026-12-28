import { el } from './panel-view.js';
import { expression, position, title } from './results.js';

const size = 12;

function button(text, action, css = '') {
  const node = el('button', css, text);
  node.type = 'button';
  node.onclick = action;
  return node;
}

export function setupNumberReport($, command, exclusive, showError, scheduleScroll) {
  const toggle = $('diagnose');
  const box = $('report');
  const list = $('findings');
  const summary = $('report-summary');
  const restore = $('restore-findings');
  const pages = $('report-pages');
  const excluded = new Set();
  let snapshot, page = 0;

  function expand(open) {
    box.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? 'Скрыть отчёт о номерах и ссылках' : 'Проверить номера и ссылки';
  }

  function reset() {
    snapshot = null;
    page = 0;
    excluded.clear();
    list.replaceChildren();
    pages.replaceChildren();
    summary.textContent = '';
    restore.hidden = true;
    expand(false);
  }

  function link(item, target, article) {
    const { kind, objectId, location } = item;
    const label = (target ? item.candidate ? 'К возможной цели · ' : 'К цели · ' : 'К месту · ') + location;
    const jump = button(label, async () => {
      if (!list.contains(article)) return;
      try {
        const { hit } = await exclusive('Ищем объект…', () =>
          command('locate', { query: { objectId, kind } }));
        if (!list.contains(article)) return;
        $('located')?.remove();
        const card = el('div');
        card.id = 'dw-located';
        card.dataset.id = objectId;
        card.tabIndex = -1;
        card.append(el('strong', '', [title(hit), position(hit), location].filter(Boolean).join(' · ')));
        if (hit.kind === 'formula' && hit.omml) card.append(expression(hit, 'Формула'));
        card.append(button('Назад к пункту', () => {
          card.remove();
          jump.focus();
        }));
        article.append(card);
        card.focus();
        scheduleScroll();
      } catch (error) { showError(error); }
    }, target ? 'dw-target' : 'dw-source');
    jump.dataset.id = objectId;
    return jump;
  }

  function row(finding) {
    const { code, id, label, reason, source, targets } = finding;
    const article = el('article');
    article.dataset.code = code;
    article.append(el('strong', '', label), el('p', '', reason));
    if (source?.objectId) article.append(link(source, false, article));
    else if (source?.location) article.append(el('p', '', source.location));
    for (const target of targets) article.append(link(target, true, article));
    article.append(button(code === 'gap' ? 'Разрешить пропуск' : 'Исключить пункт', () => {
      if (!list.contains(article)) return;
      excluded.add(id);
      draw();
    }, 'dw-exclude'));
    return article;
  }

  function draw() {
    const active = snapshot.findings.filter(item => !excluded.has(item.id));
    const total = Math.ceil(active.length / size);
    page = Math.max(0, Math.min(page, total - 1));
    summary.textContent = snapshot.summary + ' К проверке — ' + active.length +
      '. Исключено — ' + excluded.size + '.';
    restore.hidden = !excluded.size;
    list.replaceChildren(...active.slice(page * size, (page + 1) * size).map(row));
    pages.replaceChildren();
    if (total > 1) {
      const prev = button('Назад', () => { page--; draw(); });
      const next = button('Дальше', () => { page++; draw(); });
      prev.disabled = page === 0;
      next.disabled = page === total - 1;
      pages.append(prev, 'Страница ' + (page + 1) + ' из ' + total, next);
    }
    summary.focus();
  }

  restore.onclick = () => {
    excluded.clear();
    page = 0;
    draw();
  };
  toggle.onclick = async () => {
    if (!box.hidden) return expand(false);
    try {
      snapshot ??= await exclusive('Проверяем номера и ссылки…', () => command('diagnose'));
      expand(true);
      draw();
    } catch (error) { showError(error); }
  };
  return { reset };
}
