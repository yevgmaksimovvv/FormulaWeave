import { createDocsModel } from '../../src/hosts/docs-model.js';
import { readInput, reviewInput } from '../../src/core/model.js';

// Те же JSON, UTF-8 и base64url без дополнения, что у fingerprint_ в Code.gs.
async function fingerprint(parts) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

// Даже первый ответ должен соответствовать панели, открытой из документа.
// Ошибки службы могут содержать данные файла. В канал их не передаём.
function connect(run, { window: windowId, document: documentId, target, check }) {
  let receive;
  const channel = {
    addEventListener(_, listener) { receive = listener; },
    removeEventListener() { receive = null; },
    postMessage(request) {
      let delivered = false;
      function fail() {
        delivered = true;
        receive?.({ data: { id: request.id } });
      }
      if (!check || !globalThis.crypto?.subtle?.digest) return fail();
      run.withFailureHandler(fail).withSuccessHandler(async data => {
        if (!receive) return;
        if (delivered) return fail();
        delivered = true;
        try {
          const formula = data?.formula;
          if (data?.id !== request.id || data.documentId !== documentId || data.windowId !== windowId ||
              data.token !== target || formula?.format !== 'latex' || typeof formula.source !== 'string' ||
              formula.source.length > 4096 || !Array.isArray(formula.warnings) || formula.warnings.length) return fail();
          // До await отделяем проверяемую строку от изменяемого объекта ответа.
          const reply = { ...data, formula: { ...formula, warnings: [] } };
          if (await fingerprint([windowId, target, reply.formula.source]) !== check) return fail();
          receive?.({ data: reply });
        } catch { fail(); }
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
