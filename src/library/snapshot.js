export const limits = Object.freeze({items: 200, name: 72, bytes: 2 * 1024 * 1024, source: 262144});

// Integrity against accidental edits only. A matching checksum does not
// authenticate the sender or replace input validation.
/** @param {object} payload */
export async function digest(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(result)].map(value => value.toString(16).padStart(2, '0')).join('');
}
