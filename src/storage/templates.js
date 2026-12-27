import {access, Conflict, InvalidRecord} from './database.js';

const keys = ['catalog', 'templates'];
const revision = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;

/** @param {string} id @param {string} checksum */
function header(id, checksum) {
  return JSON.stringify({version:2, revision:id, checksum});
}

/** @param {string} text */
function readHeader(text) {
  try {
    const data = JSON.parse(text);
    if (typeof data.revision === 'string' && revision.test(data.revision) &&
        typeof data.checksum === 'string' && /^[0-9a-f]{64}$/u.test(data.checksum) &&
        text === header(data.revision, data.checksum)) return data.checksum;
  } catch { /* Leave unknown and damaged metadata in place. */ }
  throw new InvalidRecord();
}

/** @typedef {string | undefined} Slot */

/**
 * @param {Slot[]} current
 * @param {Slot} expected
 * @param {Slot} stamp
 */
function compare([raw, stored], expected, stamp) {
  if (raw !== expected || stored !== stamp) throw new Conflict();
}

// The legacy catalog is the only copy of the payload. Adding a revision lets
// new writers detect even A → B → A without retaining deleted templates.
export function templateStorage() {
  /** @type {Slot} */
  let stamp;

  async function read() {
    const [raw, stored] = await access(keys);
    if (stored !== undefined) {
      if (raw === undefined) throw new InvalidRecord();
      readHeader(stored);
    }
    stamp = stored;
    return raw;
  }

  // Called only after decodeLibrary has checked the checksum and every formula.
  // An old build can legitimately change catalog without updating the stamp.
  /** @param {Slot} raw */
  async function confirm(raw) {
    if (raw !== undefined) {
      const checksum = JSON.parse(raw).checksum;
      if (stamp === undefined || readHeader(stamp) !== checksum) {
        const next = header(crypto.randomUUID(), checksum);
        await access(keys, (current, table) => {
          compare(current, raw, stamp);
          table.put(next, keys[1]);
        });
        stamp = next;
      }
    }
    // A separate transaction verifies the committed snapshot before publication.
    compare(await access(keys), raw, stamp);
  }

  /** @param {Slot} expected @param {string} next */
  async function write(expected, next) {
    const updated = header(crypto.randomUUID(), JSON.parse(next).checksum);
    await access(keys, (current, table) => {
      compare(current, expected, stamp);
      table.put(next, keys[0]);
      table.put(updated, keys[1]);
    });
    stamp = updated;
  }
  return {read, confirm, write};
}
