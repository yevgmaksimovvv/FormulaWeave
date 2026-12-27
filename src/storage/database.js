/** @typedef {string | undefined} Slot */

export class Conflict extends Error {
  constructor(message = 'В другом окне библиотека изменилась. Обновите список и повторите действие.') {
    super(message);
  }
}

export class InvalidRecord extends Error {
  constructor() { super('Не удалось прочитать данные из профиля.'); }
}

/** @returns {Promise<IDBDatabase>} */
function openProfile() {
  return new Promise((resolve, reject) => {
    // Keep the 0.1.0 database version. An upgrade would lock out old clients.
    const request = indexedDB.open('formulaweave.library', 1);
    let expired = false;
    request.onupgradeneeded = () => {
      if (expired) request.transaction?.abort();
      else request.result.createObjectStore('library');
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      expired = true;
      reject(new DOMException('Закройте другие окна редактора.', 'InvalidStateError'));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (expired) db.close();
      else resolve(db);
    };
  });
}

// Read all slots in one snapshot. The callback runs synchronously inside the
// transaction, after the last read. A failed second put rolls back both writes.
/**
 * @param {IDBValidKey[]} keys
 * @param {(slots:Slot[], table:IDBObjectStore) => void} [write]
 * @returns {Promise<Slot[]>}
 */
export async function access(keys, write) {
  const db = await openProfile();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('library', write ? 'readwrite' : 'readonly');
      const table = tx.objectStore('library');
      /** @type {Slot[]} */
      const slots = [];
      /** @type {unknown} */
      let cause;
      tx.oncomplete = () => resolve(slots);
      tx.onabort = () => reject(cause ?? tx.error ?? new DOMException('Interrupted', 'AbortError'));
      for (const key of keys) {
        const request = table.openCursor(key);
        request.onsuccess = () => {
          try {
            // A present undefined value indicates corruption, not an empty slot.
            const cursor = request.result;
            if (cursor && typeof cursor.value !== 'string') throw new InvalidRecord();
            slots.push(cursor?.value);
            if (slots.length === keys.length) write?.(slots, table);
          } catch (error) {
            cause = error;
            tx.abort();
          }
        };
      }
    });
  } finally { db.close(); }
}
