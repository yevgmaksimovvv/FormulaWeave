import { createDocsModel } from '../../src/hosts/docs-model.js';
import { readInput, reviewInput } from '../../src/core/model.js';

// Даже первый ответ должен соответствовать панели, открытой из документа.
// Ошибки службы могут содержать данные файла. В канал их не передаём.
function connect(run, { window: windowId, document: documentId, target }) {
  let receive;
  const channel = {
    addEventListener(_, listener) { receive = listener; },
    removeEventListener() { receive = null; },
    postMessage(request) {
      const fail = () => receive?.({ data: { id: request.id } });
      run.withFailureHandler(fail).withSuccessHandler(data => {
        if (data?.id !== request.id || data.documentId !== documentId || data.windowId !== windowId ||
            data.token !== target || data.formula?.format !== 'latex') return fail();
        receive?.({ data });
      }).readSelection({ ...request, documentId, windowId, target });
    },
  };
  return createDocsModel({ channel });
}

const read = document.getElementById('read');
const stop = document.getElementById('stop');
const source = document.getElementById('source');
const status = document.getElementById('status');
const adapter = connect(google.script.run, document.body.dataset);

read.onclick = async () => {
  if (read.disabled) return;
  read.disabled = true;
  status.textContent = 'Проверяем выделение…';
  try {
    const item = await adapter.execute('read');
    if (stop.disabled) return;
    source.value = item.source;
    const review = reviewInput(readInput(item.source, item.format));
    status.textContent = [review.ready ? 'Текст разобран локально.' : review.error, ...review.warnings].join(' ');
  } catch {
    if (!stop.disabled) status.textContent = source.value
      ? 'Разобрать запись не удалось. Исходник остался в поле.'
      : 'Проверьте доступ и выделение. Откройте панель заново.';
  }
};

function disconnect() {
  adapter.dispose();
  read.disabled = stop.disabled = true;
  status.textContent = 'Панель отключена. Документ не изменён.';
}
stop.onclick = disconnect;
window.addEventListener('pagehide', disconnect);
