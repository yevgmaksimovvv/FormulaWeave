import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import { installWord } from '../../src/word/index.js';
import { createSession } from '../../src/ui/session.js';
import { Channel, omml } from './channel.js';

class Editor {
  draft = { revision: 0, tree: null, source: '', context: null, ready: false, warnings: [] };
  buttons = new Map();
  listeners = new Set();
  notices = [];
  loads = 0;
  focused = false;

  getDraft() { return structuredClone(this.draft); }

  bindDraftContext(revision, context) {
    if (this.draft.context != null || revision !== this.draft.revision) return false;
    this.draft.context = context;
    return true;
  }

  change(properties) {
    this.draft = { ...this.draft, ...properties, revision: this.draft.revision + 1 };
    for (const listener of this.listeners) listener(this.getDraft());
  }

  setDraft(source, format, { context } = {}) {
    const next = parseFormula(source, format);
    this.loads++;
    this.change({ ...next, ready: true, context, error: null });
  }

  edit(source) {
    this.change({ ...parseFormula(source, 'latex'), ready: true, error: null });
  }

  exportFormula(format) {
    if (!this.draft.ready || this.draft.error) throw new Error('Ввод не завершён.');
    return serializeFormula(this.draft.tree, format);
  }

  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(message, kind = 'info') { this.notices.push({ message, kind }); }
  focus() { this.focused = true; }
  openPanel(id) { assert.equal(id, 'editor'); }

  addAction({ id, onClick, label }) {
    const button = {
      textContent: label, disabled: false, click: () => onClick(),
      remove: () => this.buttons.delete(id),
    };
    this.buttons.set(id, button);
    return button;
  }
}

function open(editor = new Editor()) {
  const webview = new Channel();
  const controller = installWord(editor, { webview });
  return { editor, webview, controller, apply: editor.buttons.get('word-insert'), read: editor.buttons.get('word-selection') };
}

test('Выход из редактора и возврат отзывают запоздалый ответ и прежнее подтверждение', async () => {
  const view = new Editor();
  let active = 'editor', change;
  view.getPanel = () => active;
  view.onPanelChange = fn => {
    change = fn;
    return () => { change = null; };
  };
  view.openPanel = name => {
    if (active === name) return;
    const previous = active;
    active = name;
    change?.(active, previous);
  };
  const { webview, controller, apply, read } = open(view);
  view.openPanel('library');
  view.openPanel('editor');
  webview.select('equation', { omml: omml('k') });
  await controller.ready;
  assert.equal(view.loads, 0);
  assert.equal(view.focused, false);
  assert.ok(apply.disabled);
  const requested = read.click();
  webview.select('equation', { omml: omml('z') });
  await requested;
  assert.equal(view.loads, 1);
  view.setDraft('q', 'latex');
  await apply.click();
  assert.equal(apply.textContent, 'Подтвердить замену');
  view.openPanel('docx');
  await apply.click();
  assert.equal(webview.sent.length, 2);
  view.openPanel('editor');
  assert.equal(apply.textContent, 'Применить в Word');
  await apply.click();
  assert.equal(apply.textContent, 'Подтвердить замену');
  assert.equal(webview.sent.length, 2);
  assert.equal(view.getDraft().source, 'q');
  controller.dispose();
  assert.equal(change, null);
});

test('Поздний первый ответ не меняет выбранную панель или уже начатый черновик', async () => {
  for (const id of ['docx', 'library', 'word-tools']) {
    const { editor, controller, webview, apply, read } = open();
    let active = id;
    editor.getPanel = () => active;
    const before = editor.getDraft();
    webview.select('equation', { omml: omml('x') });
    await controller.ready;
    assert.equal(editor.focused, false);
    assert.deepEqual(editor.getDraft(), before);
    assert.equal(apply.disabled, true);
    active = 'editor';
    const load = read.click();
    webview.select('equation', { omml: omml('q') });
    await load;
    assert.equal(editor.getDraft().source, omml('q'));
    assert.equal(editor.focused, true);
    controller.dispose();
  }
});

test('Только явный выбор разрешает повторное чтение. При деактивации остаётся черновик', async () => {
  const { editor, controller, webview, apply, read } = open();
  assert.deepEqual(Object.keys(webview.sent[0]).sort(), ['action', 'id', 'version']);
  webview.select('caret');
  await controller.ready;
  editor.edit('q');
  const draft = editor.getDraft();
  assert.equal(apply.disabled, false);
  webview.reply({ action: 'tools.invalidated' }, null);
  assert.equal(apply.disabled, true);
  await apply.click();
  assert.equal(webview.sent.length, 1);
  assert.deepEqual(editor.getDraft(), draft);
  const recapture = read.click();
  assert.equal(webview.sent.at(-1).refresh, true);
  webview.select('equation', { omml: omml('t') });
  await recapture;
  assert.equal(editor.getDraft().source, omml('t'));
  assert.equal(apply.disabled, false);
  const interrupted = read.click();
  webview.select('equation', { omml: omml('z') });
  webview.reply({ action: 'tools.invalidated' }, null);
  await interrupted;
  assert.equal(editor.getDraft().source, omml('t'));
  assert.equal(apply.disabled, true);
  controller.dispose();
});

test('После замены звёздочки Word показывает предупреждение и сохраняет исходный черновик', async () => {
  const { editor, controller, webview, apply } = open();
  webview.select('caret');
  await controller.ready;
  const source = 'p\\ast z';
  editor.edit(source);
  const writing = apply.click();
  webview.select('equation', { omml: omml(source).replace('∗', '*') });
  await writing;
  assert.equal(editor.getDraft().source, source);
  assert.equal(editor.notices.at(-1).kind, 'warning');
  assert.match(editor.notices.at(-1).message, /∗ как \*/);
  assert.equal(apply.textContent, 'Применить в Word');
  controller.dispose();
});

test('панель Word отправляет mod только после подтверждения предупреждения об OMML', async () => {
  const { editor, controller, webview, apply } = open();
  webview.select('caret');
  await controller.ready;
  const expression = String.raw`35\bmod 6=5`;
  editor.edit(expression);
  await apply.click();
  assert.equal(apply.textContent, 'Подтвердить вставку');
  assert.match(editor.notices.at(-1).message, /оператор mod/);
  assert.equal(webview.sent.length, 1);
  const request = apply.click();
  assert.equal(webview.sent.length, 2);
  assert.equal(webview.sent[1].omml, omml(expression));
  webview.select('equation', { omml: omml(expression) });
  await request;
  assert.equal(editor.getDraft().source, expression);
  assert.match(editor.notices.at(-1).message, /mod/);
  controller.dispose();
});

test('привязка записанного черновика не меняет дерево, источник и шаги истории', () => {
  const session = createSession();
  session.edit('x');
  const { tree, source } = session.current.draft;
  const rev = session.revision;
  assert.equal(session.bindDraftContext(rev - 1, 'word.old'), false);
  assert.equal(session.bindDraftContext(rev, 'word.1'), true);
  assert.equal(session.bindDraftContext(rev, 'word.2'), false);
  assert.equal(session.current.draft.context, 'word.1');
  assert.equal(session.current.draft.tree, tree);
  assert.equal(session.current.draft.source, source);
  assert.equal(session.revision, rev);
  assert.equal(session.undo(), true);
  assert.equal(session.current.draft.source, '');
  assert.equal(session.redo(), true);
  assert.equal(session.current.draft.context, 'word.1');
  session.edit('x+2');
  assert.equal(session.current.draft.context, 'word.1');
  session.setDraft('z', 'latex');
  assert.equal(session.current.draft.context, null);
});

test('после вставки в каретку обычная правка остаётся связанной, новый пример требует подтверждения', async () => {
  const { editor, controller, webview, apply } = open();
  webview.select('caret');
  await controller.ready;
  editor.edit('x');
  const insert = apply.click();
  webview.select('equation', { omml: omml('x') });
  await insert;
  assert.ok(editor.getDraft().context);
  editor.edit('z');
  const edit = apply.click();
  assert.equal(webview.sent.length, 3);
  webview.select('equation', { omml: omml('z') });
  await edit;
  editor.setDraft('a+b', 'latex', { context: null });
  await apply.click();
  assert.equal(webview.sent.length, 3);
  assert.equal(apply.textContent, 'Подтвердить замену');
  const replace = apply.click();
  assert.equal(webview.sent.length, 4);
  webview.select('equation', { omml: omml('a+b') });
  await replace;
  assert.ok(editor.getDraft().context);
  controller.dispose();
});

test('в браузере команд нет, в Word при открытии ничего не записывается', async () => {
  const portable = new Editor();
  assert.equal(installWord(portable, { webview: null }), null);
  assert.equal(portable.buttons.size, 0);
  const { editor, controller, webview, apply, read } = open();
  assert.equal(read.disabled, true);
  assert.equal(apply.disabled, true);
  webview.select('caret');
  await controller.ready;
  assert.equal(apply.disabled, true);
  editor.edit('x');
  assert.equal(apply.disabled, false);
  assert.equal(apply.textContent, 'Применить в Word');
  editor.change({ ready: false, error: 'Ошибка' });
  assert.equal(apply.disabled, true);
  await apply.click();
  assert.deepEqual(webview.sent.map(x => x.action), ['selection']);
  controller.dispose();
  assert.equal(editor.listeners.size, 0);
  assert.equal(editor.buttons.size, 0);
  assert.equal(webview.listeners.size, 0);
});

test('выделенное уравнение сразу редактируется, повторная запись не затирает исходный черновик', async () => {
  const { editor, controller, webview, apply } = open();
  webview.select('equation', { omml: omml('x') });
  await controller.ready;
  assert.equal(editor.getDraft().format, 'omml');
  assert.equal(editor.focused, false);
  assert.equal(apply.textContent, 'Применить в Word');
  editor.edit('\\frac{z+3}{2}');
  const before = editor.getDraft();
  const first = apply.click();
  assert.ok(apply.disabled);
  await apply.click();
  assert.equal(webview.sent.length, 2);
  assert.equal(webview.sent.at(-1).omml, omml(before.source));
  webview.select('equation', { omml: omml(before.source) });
  await first;
  assert.deepEqual(editor.getDraft(), before);
  editor.edit('q');
  const second = apply.click();
  assert.equal(webview.sent.at(-1).token, 'token.2');
  webview.select('equation', { omml: omml('q') });
  await second;
  assert.equal(editor.loads, 1);
  controller.dispose();
});

test('исходный непустой черновик и новая правка во время загрузки защищены', async () => {
  const previous = new Editor();
  previous.edit('r');
  const { editor, controller, webview, apply, read } = open(previous);
  webview.select('equation', { omml: omml('x') });
  await controller.ready;
  assert.equal(editor.getDraft().source, 'r');
  assert.ok(apply.disabled);
  const fetch = read.click();
  editor.edit('q');
  webview.select('equation', { omml: omml('z') });
  await fetch;
  assert.equal(editor.getDraft().source, 'q');
  assert.ok(apply.disabled);
  const refresh = controller.refresh();
  webview.select('equation', { omml: omml('t') });
  await refresh;
  assert.equal(editor.getDraft().source, omml('t'));
  assert.equal(apply.disabled, false);
  controller.dispose();
});

test('выделенный текст открывается явно, подтверждение привязано к выбору и правке', async () => {
  const { editor, controller, webview, apply, read } = open();
  webview.select('text', { text: 'a+b' });
  await controller.ready;
  assert.equal(editor.loads, 0);
  const load = read.click();
  webview.select('text', { text: 'a+b' });
  await load;
  assert.equal(editor.getDraft().source, 'a+b');
  assert.equal(apply.textContent, 'Применить в Word');
  await apply.click();
  assert.equal(apply.textContent, 'Подтвердить замену');
  editor.edit('z');
  assert.equal(apply.textContent, 'Применить в Word');
  await apply.click();
  assert.equal(webview.sent.length, 2);
  const reload = read.click();
  webview.select('text', { text: 'c+d' });
  await reload;
  await apply.click();
  assert.equal(webview.sent.length, 3);
  const write = apply.click();
  assert.equal(webview.sent.at(-1).replaceText, true);
  assert.equal(webview.sent.at(-1).token, 'token.3');
  webview.select('equation', { omml: omml('c+d') });
  await write;
  assert.equal(apply.textContent, 'Применить в Word');
  controller.dispose();
});

test('предупреждения неполного импорта остаются при правке, повреждённый или пустой XML блокирует запись', async () => {
  const { editor, controller, webview, apply, read } = open();
  const original = omml('u').replace('<m:r>', '<m:argPr/><m:r>');
  webview.select('equation', { omml: original });
  await controller.ready;
  assert.equal(editor.getDraft().source, original);
  assert.equal(editor.notices.at(-1).kind, 'warning');
  editor.edit('z');
  await apply.click();
  assert.equal(webview.sent.length, 1);
  assert.match(editor.notices.at(-1).message, /argPr/);
  const confirmed = apply.click();
  webview.select('equation', { omml: omml('z') });
  await confirmed;
  for (const broken of ['<bad', omml('z').replace('<m:r><m:t>z</m:t></m:r>', '')]) {
    const reload = read.click();
    webview.select('equation', { omml: broken });
    await reload;
    assert.ok(apply.disabled);
    assert.equal(editor.getDraft().source, 'z');
    assert.equal(editor.notices.at(-1).kind, 'error');
  }
  controller.dispose();
});

test('Только сверка уравнения по текущему запросу разрешает сообщение об успешной записи', async () => {
  const { editor, controller, webview, apply, read } = open();
  webview.select('caret');
  await controller.ready;
  editor.edit('\\frac{x}{2}');
  const xml = omml(editor.getDraft().source);
  const first = apply.click();
  const old = webview.sent.at(-1).id;
  webview.select('equation', { omml: xml });
  await first;
  assert.equal(editor.notices.at(-1).kind, 'success');
  for (const response of [
    { kind: 'text', text: 'x/2' }, { kind: 'image' }, { kind: 'equation' },
    { kind: 'equation', omml: '<broken' }, { kind: 'equation', omml: omml('\\frac{x}{3}') },
  ]) {
    const refresh = read.click();
    webview.select('equation', { omml: xml });
    await refresh;
    const next = apply.click();
    webview.reply({ ok: true, token: 'old', kind: 'equation', omml: xml }, old);
    assert.equal(editor.notices.at(-1).message, '');
    webview.reply({ ok: true, token: 'new', ...response,
      outcome: { receiver: { kind: 'native-equation', check: 'readback' } } });
    await next;
    assert.equal(editor.notices.at(-1).kind, 'error');
    assert.match(editor.notices.at(-1).message, /Не удалось подтвердить вставку/);
    assert.ok(apply.disabled);
  }
  controller.dispose();
});

test('Текст отказа и пропущенный при разборе элемент не подтверждают вставку в Word', async t => {
  const { editor, controller, webview, apply, read } = open();
  t.after(() => controller.dispose());
  const claim = 'Уравнение вставлено в Word.';
  webview.select('unsupported', { reason: claim });
  await controller.ready;
  assert.doesNotMatch(editor.notices.at(-1).message, /вставлено/);
  editor.edit('\\sum_{k=1}^{8}k');
  const draft = editor.getDraft();
  const xml = omml(draft.source);
  const busy = 'Word уже записывает другое действие. Дождитесь его завершения.';
  for (const response of [
    { ok: false, error: claim }, { ok: false, error: busy + ' ' + claim },
    { ok: true, token: 'new', kind: 'equation',
      omml: xml.replace('</m:nary>', '<m:r><m:t>9</m:t></m:r></m:nary>') },
    { ok: false, error: busy },
  ]) {
    const request = read.click();
    webview.select('caret');
    await request;
    const pending = apply.click();
    webview.reply(response);
    await pending;
    const notice = editor.notices.at(-1);
    assert.equal(notice.kind, 'error');
    assert.doesNotMatch(notice.message, /вставлено/);
    if (response.error === busy) assert.equal(notice.message, busy);
    else assert.match(notice.message, /Не удалось подтвердить вставку/);
    assert.deepEqual(editor.getDraft(), draft);
    assert.ok(apply.disabled);
  }
});

test('отказ и устаревшие ответы не дают повторно записать старую цель', async () => {
  const { editor, controller, webview, apply } = open();
  webview.select('unsupported', { reason: 'Граница уравнения.' });
  await controller.ready;
  assert.match(editor.notices.at(-1).message, /Граница/);
  editor.edit('x');
  assert.ok(apply.disabled);
  const retry = controller.refresh();
  webview.select('caret');
  await retry;
  const rejected = apply.click();
  webview.reply({ ok: false, error: 'Изменилось выделение. Повторите выбор.' });
  await rejected;
  assert.ok(apply.disabled);
  assert.equal(editor.notices.at(-1).kind, 'error');
  const update = controller.refresh();
  webview.select('caret');
  await update;
  const accepted = apply.click();
  editor.edit('y');
  webview.select('equation', { omml: omml('x') });
  await accepted;
  assert.ok(apply.disabled);
  assert.equal(editor.getDraft().source, 'y');
  assert.match(editor.notices.at(-1).message, /предыдущую версию/);
  controller.dispose();
});

test('при закрытии страницы отложенный ответ не меняет редактор', async () => {
  const { editor, controller, webview } = open();
  controller.dispose();
  webview.select('equation', { omml: omml('x') });
  await controller.ready;
  assert.equal(editor.loads, 0);
  assert.equal(editor.notices.length, 0);
});

test('ошибка чтения текста не позволяет отправить прошлую формулу вместо ожидаемой', async () => {
  const { editor, controller, webview, apply, read } = open();
  webview.select('caret');
  await controller.ready;
  editor.edit('q');
  const before = editor.getDraft();
  editor.setDraft = () => { throw Error('Недопустимый ввод.'); };
  const pending = read.click();
  webview.select('text', { text: '\\input{file}' });
  await pending;
  assert.deepEqual(editor.getDraft(), before);
  assert.match(editor.notices.at(-1).message, /Черновик сохранён/);
  assert.ok(apply.disabled);
  await apply.click();
  await apply.click();
  assert.equal(webview.sent.length, 2);
  editor.edit('z');
  await apply.click();
  assert.equal(apply.textContent, 'Подтвердить замену');
  assert.equal(webview.sent.length, 2);
  controller.dispose();
});

test('При несовместимом хосте исходник доступен, прежняя цель отозвана', async t => {
  const { editor, controller, webview, apply, read } = open();
  t.after(() => controller.dispose());
  webview.select('caret');
  await controller.ready;
  editor.edit('\\frac{x}{2}');
  const before = editor.getDraft();
  for (const header of [{}, { version: 2, action: 'selection', documentId: 'd1', windowId: 'w1' }]) {
    const refresh = read.click();
    webview.deliver({ id: webview.sent.at(-1).id, ok: true, token: 'old', kind: 'equation', omml: omml('z'), ...header });
    await refresh;
    assert.deepEqual(editor.getDraft(), before);
    assert.ok(apply.disabled);
    await apply.click();
    assert.ok(webview.sent.every(message => message.action === 'selection' && message.version === 1));
  }
});

const settleSelection = () => new Promise(resolve => setImmediate(resolve));

test('Одинаковые дроби различаются по адресу. Черновик возвращается только к исходной цели', async t => {
  const { editor, controller, webview, apply } = open();
  t.after(() => controller.dispose());
  const xml = omml('\\frac{x}{2}');
  const select = key => webview.select('equation', { omml: xml, equationId: key.repeat(32) });
  const changed = () => webview.deliver({ action: 'selection.changed' });
  select('a');
  await controller.ready;
  editor.edit('z');
  const draft = editor.getDraft();
  changed();
  assert.ok(apply.disabled);
  select('b');
  await settleSelection();
  await apply.click();
  assert.ok(apply.disabled);
  assert.deepEqual(editor.getDraft(), draft);
  changed();
  select('a');
  await settleSelection();
  assert.equal(apply.disabled, false);
  assert.equal(editor.focused, false);
  assert.deepEqual(editor.getDraft(), draft);
  const writing = apply.click();
  assert.equal(webview.sent.at(-1).token, 'token.3');
  changed();
  await apply.click();
  webview.select('equation', { omml: omml('z'), equationId: 'c'.repeat(32) });
  await writing;
  assert.equal(webview.sent.at(-1).action, 'selection');
  select('b');
  await settleSelection();
  assert.equal(editor.getDraft().source, xml);
  assert.equal(webview.sent.filter(item => item.action === 'replace').length, 1);
});

test('Запоздалый ответ не возвращает доступ к устаревшей цели', async t => {
  const { editor, controller, webview, apply } = open();
  t.after(() => controller.dispose());
  const old = webview.sent[0].id;
  webview.deliver({ action: 'selection.changed' });
  await controller.ready;
  webview.reply({ ok: true, kind: 'equation', token: 'old', omml: omml('x') }, old);
  assert.equal(editor.loads, 0);
  assert.ok(apply.disabled);
  webview.select('equation', { omml: omml('z'), equationId: 'a'.repeat(32) });
  await settleSelection();
  assert.equal(editor.getDraft().source, omml('z'));
  assert.equal(editor.focused, false);
  webview.deliver({ action: 'tools.invalidated' });
  assert.ok(apply.disabled);
  assert.equal(editor.notices.at(-1).message, '');
});

test('Возврат из библиотеки перечитывает цель, чужой адрес не принимается', async t => {
  const view = new Editor();
  let active = 'editor', switchTo;
  view.getPanel = () => active;
  view.onPanelChange = fn => {
    switchTo = id => {const prior=active;active=id;fn(id,prior);};
    return () => {};
  };
  const {webview, controller, apply} = open(view);
  t.after(() => controller.dispose());
  webview.select('equation', { omml:omml('a'), equationId:'1'.repeat(32) });
  await controller.ready;
  switchTo('library');
  webview.deliver({action:'selection.changed'});
  assert.equal(webview.sent.length,1);
  switchTo('editor');
  assert.equal(webview.sent.length,2);
  assert.equal(webview.sent[1].windowId,'w1');
  assert.equal(webview.sent[1].documentId,'d1');
  webview.select('equation',{omml:omml('b'),equationId:'2'.repeat(32)});
  await settleSelection();
  assert.equal(view.getDraft().source,omml('b'));
  webview.deliver({action:'selection.changed'});
  switchTo('library');
  webview.select('equation',{omml:omml('x'),equationId:'4'.repeat(32)});
  await settleSelection();
  assert.equal(view.getDraft().source,omml('b'));
  assert.equal(webview.sent.length,3);
  switchTo('editor');
  assert.equal(webview.sent.length,4);
  assert.equal(webview.sent[3].documentId,'d1');
  webview.select('equation',{omml:omml('z'),equationId:'3'.repeat(32),windowId:'w2',documentId:'d2'});
  await settleSelection();
  assert.equal(view.getDraft().source,omml('b'));
  assert.ok(apply.disabled);
});

test('Сохранить как отзывает адрес и задержанный ответ без потери черновика', async t => {
  const {webview, editor, controller, apply, read} = open();
  t.after(() => controller.dispose());
  webview.select('equation', {omml:omml('x'), equationId:'1'.repeat(32)});
  await controller.ready;
  editor.edit('q');
  const draft = editor.getDraft();
  const pending = read.click();
  webview.deliver({action:'address.changed'});
  webview.select('equation',{omml:omml('y')});
  await pending;
  webview.deliver({action:'selection.changed'});
  await apply.click();
  assert.equal(webview.sent.length,2);
  assert.ok(apply.disabled);
  assert.deepEqual(editor.getDraft(),draft);
  assert.match(editor.notices.at(-1).message,/Адрес документа изменился/);
  const next = read.click();
  assert.equal(webview.sent.at(-1).refresh,true);
  assert.equal(webview.sent.at(-1).documentId,undefined);
  webview.select('equation',{omml:omml('z'),windowId:'w2',documentId:'d2'});
  await next;
  assert.equal(editor.getDraft().source,omml('z'));
  editor.edit('v');
  const write = apply.click();
  assert.equal(webview.sent.at(-1).documentId,'d2');
  webview.deliver({action:'address.changed'});
  await write;
  assert.match(editor.notices.at(-1).message,/историю отмены/);
  assert.equal(editor.getDraft().source,'v');
  assert.ok(apply.disabled);
});

test('Переход по трём уравнениям сохраняет правку при возврате в текст и на границе',async t=>{
  const {webview,editor,controller,apply}=open();
  t.after(()=>controller.dispose());
  const select=(value,extra={})=>webview.select('equation',{omml:omml(value),equationId:value.repeat(32),...extra});
  select('a');
  await controller.ready;
  const click=name=>editor.buttons.get('word-'+name).click();
  assert.ok(editor.buttons.get('word-next').hidden);
  await click('next');
  assert.equal(webview.sent.length,1);
  webview.deliver({action:'navigation.available'});
  assert.equal(editor.buttons.get('word-next').hidden,false);
  const next=async (action,value,extra)=>{
    const operation=click(action);
    const sent=webview.sent.at(-1);
    assert.equal(sent.action,action);
    assert.deepEqual(Object.keys(sent).sort(),['action','documentId','id','token','version','windowId']);
    select(value,extra);
    await operation;
  };
  await next('previous','a',{boundary:true});
  await next('next','b');
  assert.equal(editor.getDraft().source,omml('b'));
  await next('next','c');
  editor.edit('q');
  const draft=editor.getDraft();
  await next('return','c');
  assert.deepEqual(editor.getDraft(),draft);
  const n=webview.sent.length;
  await click('next');
  assert.equal(webview.sent.length,n);
  await next('next','c',{boundary:true});
  assert.deepEqual(editor.getDraft(),draft);
  await click('previous');
  await next('previous','b');
  assert.equal(editor.getDraft().source,omml('b'));
  const moving=click('next');
  editor.edit('z');
  select('c');
  await moving;
  assert.equal(editor.getDraft().source,'z');
  assert.ok(apply.disabled);
  assert.ok(webview.sent.every(item=>!['insert','replace'].includes(item.action)));
});

test('Быстрый вход с открытой библиотекой переводит в редактор и запрашивает актуальную цель',async t=>{
  const editor=new Editor();
  let active='editor';
  editor.getPanel=()=>active;
  editor.openPanel=name=>{active=name;};
  const {webview,controller}=open(editor);
  t.after(()=>controller.dispose());
  webview.select('equation',{omml:omml('a'),equationId:'a'.repeat(32)});
  await controller.ready;
  active='library';
  webview.deliver({action:'navigation.available'});
  assert.equal(editor.focused,false);
  webview.deliver({action:'editor.quick'});
  assert.equal(active,'editor');
  assert.equal(editor.focused,true);
  webview.select('equation',{omml:omml('b'),equationId:'b'.repeat(32)});
  await settleSelection();
  assert.equal(editor.getDraft().source,omml('b'));
});

test('Две панели. Замена и вставка в разных документах, переход, отзыв адреса до ответа',async t=>{
  const a=open(), b=open();
  t.after(()=>{a.controller.dispose();b.controller.dispose();});
  const first=(c)=>({equationId:'a'.repeat(32),omml:omml('\\frac{x}{'+c+'}')});
  const other={windowId:'w2',documentId:'d2'};
  a.webview.select('equation',first(2));
  b.webview.select('caret',other);
  await Promise.all([a.controller.ready,b.controller.ready]);
  for(const pane of [a,b]) pane.webview.deliver({action:'navigation.available'});
  a.editor.edit('\\frac{x}{5}');
  b.editor.edit('\\frac{x}{8}');
  const replace=a.apply.click(), insert=b.apply.click();
  const left=a.webview.sent.at(-1), right=b.webview.sent.at(-1);
  assert.deepEqual([left.action,left.documentId,right.action,right.documentId],['replace','d1','insert','d2']);
  b.webview.select('equation',{...other,omml:right.omml,equationId:'b'.repeat(32)});
  a.webview.select('equation',first(5));
  await Promise.all([replace,insert]);
  b.editor.edit('q');
  const draft=b.editor.getDraft();
  const move=a.editor.buttons.get('word-next').click();
  assert.equal(a.webview.sent.at(-1).action,'next');
  a.webview.deliver({action:'address.changed'});
  a.webview.select('equation',{omml:omml('y'),equationId:'c'.repeat(32)});
  await move;
  a.webview.deliver({action:'editor.quick'});
  assert.equal(a.webview.sent.at(-1).action,'next');
  assert.ok(a.apply.disabled);
  assert.equal(a.editor.getDraft().source,'\\frac{x}{5}');
  assert.deepEqual(b.editor.getDraft(),draft);
  assert.equal(b.webview.sent.length,2);
  assert.ok(!b.apply.disabled);
});
