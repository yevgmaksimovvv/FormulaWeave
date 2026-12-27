import { DOMParser, XMLSerializer, onWarningStopParsing } from '@xmldom/xmldom';

// Callers enforce their own size, depth and declaration limits before parsing.
/**
 * @param {string} text
 * @param {string} invalid
 */
export function parseRoot(text, invalid) {
  try {
    const parser = new DOMParser({ locator: false, onError: onWarningStopParsing });
    const root = parser.parseFromString(text, 'application/xml').documentElement;
    if (root) return root;
  } catch {
    // The parser's diagnostics can contain document text.
  }
  throw new Error(invalid);
}

/** @param {ReturnType<typeof parseRoot>} element */
export function serialize(element) {
  return new XMLSerializer().serializeToString(element);
}
