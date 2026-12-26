// Independent, deterministic data for the library tests and measurements.
// The fixtures contain no Word selections, document names or imported files.
const examples = [
  'a^{2}+b^{2}=c^{2}',
  '\\frac{p+\\sqrt{q^{2}+4}}{3}',
  '\\int_0^1{t^2}\\,dt',
  '\\sum_{j=1}^{n}{j^2}+\\cos t',
  '\\begin{pmatrix}1&0\\\\2&1\\end{pmatrix}',
];

export function expressions(count, extended = false) {
  return Array.from({length:count}, (_, index) => {
    const n = index + 1;
    const source = extended ? Array.from({length:12}, (_, k) =>
      '\\frac{a_{'+k+'}^{2}+b_{'+k+'}^{2}}{'+(n+k)+'}').join('+') :
      examples[index % examples.length] + '+' + n;
    return {
      name:'Пример ' + n, source, format:'latex',
      variant:n % 4 === 1 ? 'bold' : null,
      color:n % 8 === 1 ? '#087558' : null,
    };
  });
}

// Call only in a fresh test-owned Chromium context.
export async function seed(page, text) {
  await page.evaluate(async value => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('formulaweave.library', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('library');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    try {
      await new Promise((resolve, reject) => {
        const tx = database.transaction('library', 'readwrite');
        tx.objectStore('library').put(value, 'catalog');
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
    } finally { database.close(); }
  }, text);
}
