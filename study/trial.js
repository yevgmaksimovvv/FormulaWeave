import template from '../src/ui/index.html';
import { builtIn, methods, sample, change, matches } from './tasks.js';

const $ = id => document.getElementById(id);
const clock = `<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7">
  <circle cx="10" cy="10" r="8"/><path d="M10 5v5l3 2"/></svg>`;
const arrow = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8">
  <path d="M2 10h15m-6-6 6 6-6 6"/></svg>`;

function countActions(frame) {
  const counts = { keys: 0, pointers: 0, focus: 0 };
  const modifiers = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph']);
  const win = frame.contentWindow;
  win.addEventListener('keydown', event => {
    if (event.isTrusted && !modifiers.has(event.key)) counts.keys++;
  }, true);
  win.addEventListener('pointerdown', event => {
    if (event.isTrusted && event.button === 0) counts.pointers++;
  }, true);
  win.addEventListener('focusin', event => {
    if (event.isTrusted) counts.focus++;
  }, true);
  return counts;
}

// The standalone MathLive frame has no other tab stops. Let MathLive find
// its own placeholders first, then handle only a Tab that would leave it.
function connectTabExit(frame) {
  const win = frame.contentWindow;
  let direction;
  win.addEventListener('keydown', event => {
    const tab = event.key === 'Tab' && !event.altKey && !event.metaKey && !event.ctrlKey;
    direction = tab ? (event.shiftKey ? 'backward' : 'forward') : null;
  }, true);
  win.addEventListener('keyup', () => { direction = null; }, true);
  win.document.getElementById('editor').addEventListener('move-out', event => {
    if (!direction || !event.cancelable || event.detail.direction !== direction) return;
    event.preventDefault();
    const target = direction === 'backward' ? $('leave') : $('stop');
    direction = null;
    target.focus();
  });
}

export function trial({ method, variant }, number, finish) {
  const internal = builtIn(method);
  const title = methods[method];
  $('study').innerHTML = `
    <section class="prompt" aria-labelledby="task">
      <div>
        <div class="phase">Задание ${number} из 2 · ${title}
          <span class="time">${clock}<span role="timer" id="time">00:00</span></span>
        </div>
        <h1 id="task" tabindex="-1" aria-live="polite">Наберите формулу по образцу</h1>
      </div>
      <div class="target-math">Образец ${sample(variant)}</div>
    </section>
    ${internal ? `<iframe id="surface" title="Редактор ${title}"></iframe>` : `
      <section class="sheet external">
        <h2>Работайте в отдельном окне</h2>
        <p>Используйте пустой учебный документ. Отметьте здесь, когда первая формула будет готова.</p>
        <p>Страница учитывает время, включая переходы между окнами. Действия и результат в другом приложении можно будет отметить вручную.</p>
      </section>`}
    <div class="tray">
      <button id="stop" class="stop">Не удалось выполнить</button>
      <button id="checkpoint" class="primary">Формула готова ${arrow}</button>
    </div>`;
  const frame = $('surface');
  let resize, timer;
  function dispose() {
    clearInterval(timer);
    resize?.disconnect();
    frame?.remove();
  }
  function begin(editor) {
    $('study').style.visibility = '';
    $('task').focus({ preventScroll: true });
    editor?.focus();
    window.scrollTo(0, 0);
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const result = {
      variant, method, firstMs: null, firstMatchMs: null,
      firstCorrect: null, finalCorrect: null,
      actions: editor ? countActions(frame) : null,
    };
    timer = setInterval(() => {
      const seconds = Math.floor(elapsed() / 1000);
      $('time').textContent = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
    }, 250);
    editor?.onChange(draft => {
      if (result.firstMs === null && result.firstMatchMs === null && matches(draft, variant)) {
        result.firstMatchMs = elapsed();
      }
    });
    $('stop').onclick = () => close(false);
    $('checkpoint').onclick = event => {
      if (event.detail > 1) return;
      if (result.firstMs !== null) return close(true);
      result.firstMs = elapsed();
      if (editor) {
        result.firstCorrect = matches(editor.getDraft(), variant);
        if (result.firstCorrect) result.firstMatchMs ??= result.firstMs;
      } else {
        document.querySelector('.external p').textContent = 'Отметьте здесь, когда закончите правку в учебном документе.';
      }
      $('task').textContent = change(variant);
      $('checkpoint').textContent = 'Завершить задание';
      $('task').focus({ preventScroll: true });
      editor?.focus();
      window.scrollTo(0, 0);
    };
    function close(completed) {
      result.elapsedMs = elapsed();
      result.completed = completed;
      if (completed && editor) result.finalCorrect = matches(editor.getDraft(), variant, true);
      dispose();
      finish(result);
    }
  }
  if (frame) {
    // Both built-in editors start in a fresh document. No Word, library or document panels.
    $('study').style.visibility = 'hidden';
    frame.onload = async () => {
      const body = frame.contentDocument.body;
      const editor = frame.contentWindow.studyEditor;
      if (!editor) {
        dispose();
        $('study').style.visibility = '';
        $('study').innerHTML = '<p role="alert">Редактор не открылся. Обновите страницу и проверьте файлы сборки.</p>';
        return;
      }
      await frame.contentDocument.fonts.ready;
      if (!frame.isConnected) return;
      const size = () => { frame.style.height = Math.ceil(body.getBoundingClientRect().height) + 'px'; };
      resize = new ResizeObserver(size);
      resize.observe(body);
      size();
      if (method === 'mathlive') connectTabExit(frame);
      begin(editor);
    };
    frame.srcdoc = template.replace('src="app.js"', 'src="editor.js"')
      .replace('<body>', `<body class="embedded" data-method="${method}">`)
      .replace('</head>', '<link rel="stylesheet" href="study.css"></head>');
  } else {
    begin(null);
  }
  return dispose;
}
