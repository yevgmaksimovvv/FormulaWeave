import { createDocxService } from './service.js';

export { openDocx } from './document.js';
export { createDocxService, pageSize } from './service.js';

if (typeof DedicatedWorkerGlobalScope !== 'undefined' && self instanceof DedicatedWorkerGlobalScope) {
  const service = createDocxService();
  self.onmessage = ({ data: { id, command } }) => {
    try {
      const result = service.execute(command);
      const transfer = command.type === 'export' ? [result.bytes.buffer] : [];
      self.postMessage({ id, result }, transfer);
    } catch (error) {
      self.postMessage({ id, error: error.message });
    }
  };
  self.postMessage({ ready: true });
}
