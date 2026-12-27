/** @OnlyCurrentDoc */

// Привязка живёт только в экземпляре панели. Из браузера нельзя выбрать файл.
function fingerprint_(parts) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    JSON.stringify(parts), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function snapshot_(windowId, expectedDocument) {
  const doc = DocumentApp.getActiveDocument();
  const file = doc.getId(), tab = doc.getActiveTab().getId();
  if (!file || !tab) throw Error();
  const documentId = fingerprint_([windowId, file, tab]);
  if (expectedDocument !== undefined && documentId !== expectedDocument) throw Error();

  const selection = doc.getSelection();
  if (!selection) throw Error();
  const ranges = selection.getRangeElements();
  const types = DocumentApp.ElementType;
  if (ranges.length !== 1 || ranges[0].getElement().getType() !== types.TEXT) throw Error();
  const range = ranges[0], text = range.getElement().asText();
  const paragraph = text.getParent(), body = paragraph.getParent();
  if (paragraph.getType() !== types.PARAGRAPH || body.getType() !== types.BODY_SECTION) throw Error();
  const row = body.getChildIndex(paragraph), column = paragraph.getChildIndex(text);
  // Text может содержать соседние слова. Они остаются внутри Apps Script.
  const value = text.getText();
  const partial = range.isPartial();
  const start = partial ? range.getStartOffset() : 0;
  const end = partial ? range.getEndOffsetInclusive() : value.length - 1;
  if (![row, column, start, end].every(n => Number.isSafeInteger(n) && n >= 0) ||
      end < start || end >= value.length || end - start >= 4096) throw Error();
  const source = value.slice(start, end + 1);
  const inner = source.slice(2, -2);
  if (!source.startsWith('\\(') || !source.endsWith('\\)') || !inner.trim() ||
      /\\[()\[\]]|[$\r\n\u2028\u2029]/.test(inner)) throw Error();
  const target = fingerprint_([documentId, row, column, start, end, source]);
  return { documentId, target, source };
}

// Это вход стенда. Меню, автоматических обработчиков и команд записи нет.
function showProbe_() {
  const windowId = Utilities.getUuid();
  let binding;
  try { binding = snapshot_(windowId); }
  catch { throw Error('Проверьте доступ и выделите одну запись LaTeX вместе с разделителями.'); }
  const page = HtmlService.createTemplateFromFile('Panel');
  page.client = HtmlService.createHtmlOutputFromFile('Client').getContent();
  page.windowId = windowId;
  page.documentId = binding.documentId;
  page.target = binding.target;
  page.check = fingerprint_([windowId, binding.target, binding.source]);
  DocumentApp.getUi().showSidebar(page.evaluate().setTitle('FormulaWeave'));
}

function readSelection(request) {
  try {
    const { version, action, id, documentId, windowId, target } = request;
    if (Object.keys(request).length !== 6 || version !== 1 || action !== 'selection' ||
        typeof id !== 'string' || !/^formulaweave\.docs\.\d{1,16}$/.test(id) ||
        typeof windowId !== 'string' || !/^[a-f0-9-]{36}$/i.test(windowId) ||
        typeof documentId !== 'string' || typeof target !== 'string') throw Error();
    const current = snapshot_(windowId, documentId);
    if (target !== current.target) throw Error();
    return { version, action, id, documentId, windowId, ok: true, token: target,
      formula: { version: 1, source: current.source, format: 'latex', warnings: [] } };
  } catch {
    throw Error('Выделение недоступно.');
  }
}
