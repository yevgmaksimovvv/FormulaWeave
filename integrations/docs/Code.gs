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

// Снимок только выделенного уравнения. Неизвестные узлы не сравниваем по виду.
function equationShape_(root) {
  const types = DocumentApp.ElementType;
  let remaining = 512, size = 0;
  function visit(node, depth) {
    if (--remaining < 0 || depth > 32) throw Error();
    const type = node.getType();
    if (type === types.TEXT) {
      const value = node.asText().getText();
      if (typeof value !== 'string' || (size += value.length) > 4096) throw Error();
      return ['text', value];
    }
    if (type === types.EQUATION_FUNCTION_ARGUMENT_SEPARATOR) return ['separator'];
    let container, shape;
    if (type === types.EQUATION && depth === 0) {
      container = node.asEquation();
      shape = ['equation'];
    } else if (type === types.EQUATION_FUNCTION) {
      container = node.asEquationFunction();
      const code = container.getCode();
      if (typeof code !== 'string' || !code || code.length > 128) throw Error();
      shape = ['function', code];
    } else throw Error();
    const count = container.getNumChildren();
    if (!Number.isSafeInteger(count) || count < 0 || count > remaining) throw Error();
    for (let i = 0; i < count; i++) shape.push(visit(container.getChild(i), depth + 1));
    return shape;
  }
  const shape = visit(root, 0);
  if (!size) throw Error();
  return shape;
}

function context_(windowId, expectedDocument, expectedTarget) {
  const doc = DocumentApp.getActiveDocument();
  const file = doc.getId(), tab = doc.getActiveTab().getId();
  if (!file || !tab) throw Error();
  const documentId = fingerprint_([windowId, file, tab]);
  if (expectedDocument !== undefined && documentId !== expectedDocument) throw Error();

  const selection = doc.getSelection(), cursor = doc.getCursor();
  if (!!selection === !!cursor) throw Error();
  const types = DocumentApp.ElementType;
  let element;
  if (selection) {
    const ranges = selection.getRangeElements();
    if (ranges.length !== 1 || ranges[0].isPartial() !== false) throw Error();
    element = ranges[0].getElement();
    if (element.getType() !== types.EQUATION) throw Error();
  } else {
    element = cursor.getElement();
    if (![types.TEXT, types.PARAGRAPH].includes(element.getType())) throw Error();
  }
  const paragraph = element.getType() === types.PARAGRAPH ? element : element.getParent();
  if (paragraph.getType() !== types.PARAGRAPH) throw Error();
  const body = paragraph.getParent();
  if (body.getType() !== types.BODY_SECTION) throw Error();
  const row = body.getChildIndex(paragraph);
  if (!Number.isSafeInteger(row) || row < 0 || doc.getActiveTab().getId() !== tab) throw Error();

  // Внутри абзаца можно продолжать печатать. Индекс не удостоверяет цель записи.
  const target = fingerprint_([documentId, row]);
  if (expectedTarget === undefined) return { documentId, target };
  if (target !== expectedTarget) throw Error();

  const kind = selection ? 'equation' : 'cursor';
  const inParagraph = element.getType() === types.PARAGRAPH;
  const column = inParagraph ? null : paragraph.getChildIndex(element);
  const offset = selection ? null : cursor.getOffset();
  if ((!inParagraph && (!Number.isSafeInteger(column) || column < 0)) ||
      (cursor && (!Number.isSafeInteger(offset) || offset < 0))) throw Error();
  const shape = selection ? equationShape_(element) : null;
  const position = fingerprint_([target, kind, column, offset, shape]);
  if (doc.getId() !== file || doc.getActiveTab().getId() !== tab) throw Error();
  return { documentId, target, position, kind };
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
  return verify_(request, false);
}

function checkTransfer(request) {
  return verify_(request, true);
}

function verify_(request, transfer) {
  try {
    const { version, id, windowId, documentId, target } = request;
    if (Object.keys(request).length !== (transfer ? 6 : 5) || version !== 1 ||
        !Number.isSafeInteger(id) || id < 1 ||
        typeof windowId !== 'string' || !/^[a-f0-9-]{36}$/i.test(windowId) ||
        typeof documentId !== 'string' || typeof target !== 'string') throw Error();
    if (transfer && request.position !== null &&
        (typeof request.position !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(request.position))) throw Error();
    const current = context_(windowId, documentId, transfer ? target : undefined);
    if (target !== current.target ||
        (transfer && request.position !== null && request.position !== current.position)) throw Error();
    return { version, id, windowId, ...current, ok: true };
  } catch {
    if (transfer) throw Error('Проверьте доступ и заново выберите место вставки или одну целую формулу.');
    throw Error('Проверьте доступ и верните курсор в исходный абзац той же вкладки.');
  }
}
