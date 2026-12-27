import { isRecord } from './input.js';

export const protocolVersion = 1;
export const offline = Object.freeze({ read: false, insert: false, replace: false, undo: false });
export const capabilities = Object.freeze({
  local: offline,
  docs: Object.freeze({ ...offline, read: true }),
  word: Object.freeze({ ...offline, read: true, insert: true, replace: true }),
});

/** @param {unknown} value @returns {value is string} */
function identifier(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value);
}

// Первое чтение и явное обновление получают адрес от самой среды.
// При записи ответ должен назвать прежнюю цель и выдать новую.
/**
 * @typedef {{windowId: string, documentId: string}} Address
 * @typedef {{id: string, action: string, address: Address | null, token: string | null}} Request
 * @param {unknown} data
 * @param {Request} request
 */
export function readReply(data, request) {
  if (!isRecord(data)) return null;
  const { version, action, id, documentId, windowId, previousToken, ...body } = data;
  if (version !== protocolVersion || id !== request.id || action !== request.action ||
      !identifier(documentId) || !identifier(windowId)) return null;
  const { address, token } = request;
  if (address && (address.documentId !== documentId || address.windowId !== windowId)) return null;
  if (token ? previousToken !== token : 'previousToken' in data) return null;
  if (body.ok === true) {
    if (!identifier(body.token) || body.token === token) return null;
  } else if (body.ok !== false || typeof body.error !== 'string' || Object.keys(body).length !== 2) {
    return null;
  }
  return { address: { documentId, windowId }, body };
}
