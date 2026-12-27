import { createDocxService } from './service.js';
import source from './worker-source.js';

const failure = 'Связь с обработчиком DOCX потеряна. Откройте исходный файл или последнюю сохранённую копию заново.';
const stopped = () => new DOMException('Операция отменена.', 'AbortError');

function valid(command, result) {
  const { type, documentId, revision } = command;
  if (!result?.documentId) return false;
  if (type === 'open') return result.revision === 0;
  const advances = ['confirm', 'undo', 'redo'].includes(type);
  return result.documentId === documentId && result.revision === revision + Number(advances) &&
    (type !== 'page' || result.searchId === command.searchId) &&
    (type !== 'export' || result.bytes instanceof Uint8Array);
}

// One transport owns one document. Never replay a command or switch owners
// after handing over the input buffer, even if a reply is lost during commit.
export function createProcessor(onFailure) {
  let worker, address, local, closed = false, serial = 0;
  const pending = new Map();

  function release() {
    worker?.terminate();
    worker = null;
    if (address) URL.revokeObjectURL(address);
    address = null;
  }

  function dispose(error = stopped()) {
    if (closed) return;
    closed = true;
    release();
    local = null;
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    pending.clear();
  }

  function lost() {
    if (closed) return;
    const error = Error(failure);
    dispose(error);
    onFailure(error);
  }

  function receive({ data }) {
    const request = pending.get(data?.id);
    if (!request) return;
    if (typeof data.error === 'string') request.reject(Error(data.error));
    else if (valid(request.command, data.result)) request.resolve(data.result);
    else return lost();
    clearTimeout(request.timer);
    pending.delete(data.id);
  }

  // A constructor exception, CSP error or silent startup failure all leave
  // the input on the page. A late ready event cannot resurrect this Worker.
  async function start() {
    if (source && typeof Worker === 'function' && !window.chrome?.webview &&
        location.origin !== 'https://formulaweave.invalid') {
      try {
        address = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
        worker = new Worker(address, { name: 'FormulaWeave DOCX' });
        await new Promise((resolve, reject) => {
          const timer = setTimeout(reject, 5000);
          function finish(ok) {
            clearTimeout(timer);
            if (ok) resolve();
            else reject();
          }
          pending.set(0, { reject: () => finish(false) });
          worker.onmessage = event => finish(event.data?.ready === true);
          worker.onerror = worker.onmessageerror = event => { event.preventDefault(); finish(false); };
        });
        if (closed) throw stopped();
        URL.revokeObjectURL(address);
        address = null;
        worker.onmessage = receive;
        worker.onerror = worker.onmessageerror = event => { event.preventDefault(); lost(); };
        return;
      } catch {
        release();
      } finally {
        pending.delete(0);
      }
    }
    if (!closed) local = createDocxService();
  }

  const ready = start();
  async function execute(command, signal) {
    await ready;
    if (closed || signal?.aborted) throw stopped();
    if (local) return local.execute(command);
    const id = ++serial;
    function abandon() {
      const request = pending.get(id);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(id);
      request.reject(stopped());
    }
    return new Promise((resolve, reject) => {
      pending.set(id, { command, resolve, reject, timer: setTimeout(lost, 120_000) });
      signal?.addEventListener('abort', abandon);
      try {
        const transfer = command.type === 'open' && command.bytes instanceof ArrayBuffer ? [command.bytes] : [];
        worker.postMessage({ id, command }, transfer);
      } catch { lost(); }
    }).finally(() => signal?.removeEventListener('abort', abandon));
  }

  return { execute, dispose, get closed() { return closed; }, get mode() { return local ? 'sync' : 'worker'; } };
}
