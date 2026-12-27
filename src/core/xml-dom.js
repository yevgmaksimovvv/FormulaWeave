import { DOMParser, XMLSerializer, onWarningStopParsing } from '@xmldom/xmldom';

const xml = 'http://www.w3.org/XML/1998/namespace';
const xmlns = 'http://www.w3.org/2000/xmlns/';

// Validate the decoded URI even for unused declarations in nested elements.
/** @param {import('@xmldom/xmldom').Document} doc */
function validNamespaces(doc) {
  for (const element of doc.getElementsByTagName('*')) {
    if (element.prefix === 'xmlns') return false;
    for (const attr of element.attributes) {
      if (attr.name !== 'xmlns' && attr.prefix !== 'xmlns') continue;
      const prefix = attr.prefix ? attr.localName : '';
      if (prefix === 'xmlns' || attr.value === xmlns || (prefix && !attr.value)) return false;
      if ((prefix === 'xml') !== (attr.value === xml)) return false;
    }
  }
  return true;
}

// Callers enforce their own size, depth and declaration limits before parsing.
/**
 * @param {string} text
 * @param {string} invalid
 */
export function parseRoot(text, invalid) {
  try {
    const parser = new DOMParser({ locator: false, onError: onWarningStopParsing });
    const doc = parser.parseFromString(text, 'application/xml');
    if (doc.documentElement && validNamespaces(doc)) return doc.documentElement;
  } catch {
    // The parser's diagnostics can contain document text.
  }
  throw new Error(invalid);
}

/** @param {ReturnType<typeof parseRoot>} element */
export function serialize(element) {
  return new XMLSerializer().serializeToString(element);
}
