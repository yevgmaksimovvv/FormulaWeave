import { createDocxService } from './service.js';

export { openDocx } from './document.js';
export { createDocxService, pageSize } from './service.js';

if (typeof DedicatedWorkerGlobalScope !== 'undefined' && self instanceof DedicatedWorkerGlobalScope) {
  const service = createDocxService();
  self.onmessage = ({ data: { id, command } }) => {
    let result;
    try {
      result = service.execute(command);
    } catch (error) {
      self.postMessage({ id, error: error.message });
      return;
    }
    // A commit may already have advanced the revision. Let a failed reply
    // reach the Worker's error handler so the client discards this session.
    const transfer = command.type === 'export' ? [result.bytes.buffer] : [];
    self.postMessage({ id, result }, transfer);
  };
  self.postMessage({ ready: true });
}
