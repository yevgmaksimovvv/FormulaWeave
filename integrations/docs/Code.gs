/** @OnlyCurrentDoc */

function onOpen() {
  DocumentApp.getUi().createMenu('FormulaWeave')
    .addItem('Открыть панель', 'showPanel_').addToUi();
}

function fingerprint_(parts) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    JSON.stringify(parts), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function context_(windowId, expectedDocument) {
  const doc = DocumentApp.getActiveDocument();
  const file = doc.getId(), tab = doc.getActiveTab().getId();
  if (!file || !tab) throw Error();
  const documentId = fingerprint_([windowId, file, tab]);
  if (expectedDocument !== undefined && documentId !== expectedDocument) throw Error();

  const cursor = doc.getCursor();
  if (!cursor) throw Error();
  const types = DocumentApp.ElementType, element = cursor.getElement();
  const paragraph = element.getType() === types.TEXT ? element.getParent() : element;
  if (paragraph.getType() !== types.PARAGRAPH) throw Error();
  const body = paragraph.getParent();
  if (body.getType() !== types.BODY_SECTION) throw Error();
  const row = body.getChildIndex(paragraph);
  if (!Number.isSafeInteger(row) || row < 0 || doc.getActiveTab().getId() !== tab) throw Error();

  // Внутри абзаца можно продолжать печатать. Индекс не удостоверяет цель записи.
  return { documentId, target: fingerprint_([documentId, row]) };
}

function showPanel_() {
  const windowId = Utilities.getUuid();
  let context;
  try { context = context_(windowId); }
  catch { throw Error('Проверьте доступ и поставьте курсор в обычный абзац документа.'); }
  const page = HtmlService.createTemplateFromFile('Panel');
  page.client = HtmlService.createHtmlOutputFromFile('Client').getContent();
  page.windowId = windowId;
  page.documentId = context.documentId;
  page.target = context.target;
  DocumentApp.getUi().showSidebar(page.evaluate().setTitle('FormulaWeave'));
}

function checkContext(request) {
  try {
    const { version, id, windowId, documentId, target } = request;
    if (Object.keys(request).length !== 5 || version !== 1 ||
        !Number.isSafeInteger(id) || id < 1 ||
        typeof windowId !== 'string' || !/^[a-f0-9-]{36}$/i.test(windowId) ||
        typeof documentId !== 'string' || typeof target !== 'string') throw Error();
    const current = context_(windowId, documentId);
    if (target !== current.target) throw Error();
    return { version, id, windowId, documentId, target, ok: true };
  } catch {
    throw Error('Проверьте доступ и верните курсор в исходный абзац той же вкладки.');
  }
}
