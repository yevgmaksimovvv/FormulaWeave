import {button, element, glyph, labelButton} from './components.js';

const colors = [
  ['Графитовый', '#222D42'], ['Синий', '#245BBC'], ['Фиолетовый', '#5343CF'], ['Пурпурный', '#922F81'],
  ['Красный', '#B42C44'], ['Терракотовый', '#B14B17'], ['Зелёный', '#087558'], ['Бирюзовый', '#007386'],
];
const faces = [
  ['Обычное прямое начертание', 'normal', 'А'], ['Полужирное', 'bold', 'Ж'],
  ['Курсив', 'italic', 'К'], ['Полужирный курсив', 'bold-italic', 'Ж'],
];

// One Tab stop per toolbar. Arrow keys move focus without changing a formula.
function choices(root, label, options, property, apply) {
  const toolbar = element('div', property === 'variant' ? 'fw-faces' : 'fw-colors');
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', label);
  root.append(toolbar);
  const buttons = options.map(([name, value, letter], index) => {
    const btn = labelButton(button(''), name);
    btn.dataset[property] = value;
    if (letter) {
      btn.className = 'fw-' + value;
      const symbol = element('span', '', letter);
      symbol.setAttribute('aria-hidden', 'true');
      btn.append(symbol);
    } else {
      const swatch = element('span', 'fw-swatch');
      swatch.style.setProperty('--swatch', value);
      swatch.append(glyph('ready'));
      btn.append(swatch);
    }
    btn.onclick = () => apply({[property]: btn.getAttribute('aria-pressed') === 'true' ? null : value});
    btn.onkeydown = event => {
      const count = buttons.length;
      const next = {
        ArrowLeft:(index + count - 1) % count, ArrowRight:(index + 1) % count,
        Home:0, End:count - 1,
      }[event.key];
      if (!Number.isInteger(next)) return;
      event.preventDefault();
      buttons.forEach((b, i) => {b.tabIndex = i === next ? 0 : -1;});
      buttons[next].focus();
    };
    toolbar.append(btn);
    return btn;
  });
  return (selected, ready) => {
    const pressed = buttons.find(btn => btn.dataset[property] === selected);
    const focus = buttons.includes(document.activeElement) ? document.activeElement : pressed || buttons[0];
    for (const btn of buttons) {
      btn.disabled = !ready;
      btn.tabIndex = btn === focus ? 0 : -1;
      btn.setAttribute('aria-pressed', String(btn === pressed));
    }
    toolbar.setAttribute('aria-label', label + '. ' + (pressed ? pressed.title : 'Без изменения') +
      '. Стрелки выбирают кнопку. Повторное нажатие снимает выбор.');
  };
}

export function installToolbar(editor, format, saveDraft) {
  const panel = element('div', 'fw-appearance');
  const toggle = button('Оформление', 'fw-style-toggle', 'paint');
  toggle.append(glyph('menu'));
  const box = element('div', 'fw-style-choices');
  box.id = 'fw-style-choices';
  toggle.setAttribute('aria-controls', box.id);
  toggle.title = 'Оформление всей формулы';
  function expand(value) {
    box.hidden = !value;
    toggle.setAttribute('aria-expanded', String(value));
  }
  toggle.onclick = () => expand(box.hidden);
  expand(false);

  const save = button('Сохранить', 'fw-save', 'bookmark');
  save.setAttribute('aria-haspopup', 'dialog');
  save.title = 'Сохранить в библиотеке';
  save.onclick = saveDraft;
  const note = element('p', 'fw-contrast-note');
  note.setAttribute('role', 'status');
  panel.append(toggle, box, save, note);
  // Mouse clicks retain the visual caret. Keyboard focus stays with the
  // selected command. No document-wide keyboard listeners are installed.
  panel.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse') event.preventDefault();
  });

  let applying = false;
  function apply(changes) {
    applying = true;
    try { format.apply(editor.getDraft(), changes); }
    catch (error) { editor.notify(error.message, 'error'); }
    finally {
      applying = false;
      refresh();
    }
  }

  const setFace = choices(box, 'Начертание всей формулы', faces, 'variant', apply);
  const setColor = choices(box, 'Цвет всей формулы', colors, 'color', apply);
  const reset = labelButton(button('Сбросить', 'fw-reset', 'clear'),
    'Сбросить оформление и вернуть исходное начертание и цвет');
  reset.onclick = () => {
    if (document.activeElement === reset) toggle.focus();
    apply({variant:null, color:null});
  };
  box.append(reset);
  document.querySelector('#editorPanel .canvas').prepend(panel);

  function refresh(draft = editor.getDraft()) {
    if (applying) return;
    const {color, variant} = format.current(draft);
    setFace(variant, draft.ready);
    setColor(color, draft.ready);
    const label = colors.find(([,value]) => value === color)?.[0] ?? color;
    const message = label ? 'Цвет «' + label + '» сохранится. На экране действуют системные цвета.' : '';
    if (note.textContent !== message) note.textContent = message;
    reset.disabled = !draft.ready || !(color || variant);
    save.disabled = !draft.ready;
  }
  editor.onChange(refresh);
  refresh();
  return {refresh};
}
