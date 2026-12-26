import {icon} from '../ui/icons.js';
import {describe} from '../ui/description.js';
import {serializeFormula} from '../core/index.js';

const strokes = {
  bookmark:'M6 4q0-1 1-1h10q1 0 1 1v17l-6-4-6 4z',
  paint:'M11 13l8-10q2-2 3 0L14 15M14 15q1 7-11 6c4-3 1-10 8-8Zm-4-2 4 3',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
  download:'M4 15v4q0 1 1 1h14q1 0 1-1v-4M12 3v12m-5-5 5 5 5-5',
  upload:'M4 15v4q0 1 1 1h14q1 0 1-1v-4M12 15V3m-5 5 5-5 5 5',
  more:'M5 12h.2M12 12h.2M19 12h.2',
};

export function element(tag, css, label) {
  const el = document.createElement(tag);
  if (css) el.className = css;
  if (label !== undefined) el.textContent = label;
  return el;
}

export function glyph(name) {
  const el = element('span', 'fw-icon');
  el.setAttribute('aria-hidden', 'true');
  // Only application-owned drawing commands appear in this markup.
  el.innerHTML = Object.hasOwn(strokes, name) ?
    '<svg class="icon" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="' + (name === 'more' ? '3.2' : '1.8') + '" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="' + strokes[name] + '"/></svg>' : icon(name);
  return el;
}

export function button(text, css, drawing) {
  const el = element('button', css, text);
  el.type = 'button';
  if (drawing) el.prepend(glyph(drawing));
  return el;
}

export function labelButton(el, label) {
  el.title = label;
  el.setAttribute('aria-label', label);
  return el;
}

const previewSizes = new ResizeObserver(entries => {
  for (const {target} of entries) {
    if (!target.isConnected) previewSizes.unobserve(target);
    else if (target.scrollWidth > target.clientWidth || target.scrollHeight > target.clientHeight) target.tabIndex = 0;
    else target.removeAttribute('tabindex');
  }
});

export function preview(tree) {
  const view = element('div', 'fw-preview');
  const label = describe(tree);
  view.setAttribute('role', 'img');
  view.setAttribute('aria-label', label);
  if (label.length > 2000) {
    view.append(element('span', 'fw-muted', 'Длинная формула. Откройте её в редакторе.'));
    return view;
  }
  // Serialize only the checked tree. No markup supplied by a file or a
  // document is ever inserted in this page.
  const xml = serializeFormula(tree, 'mathml').text;
  const math = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
  if (math.localName !== 'math') throw new Error('Не удалось показать формулу.');
  view.append(document.importNode(math, true));
  requestAnimationFrame(() => { if (view.isConnected) previewSizes.observe(view); });
  return view;
}
