import test from 'node:test';
import assert from 'node:assert/strict';
import { createWordClient, wordWebView } from '../../src/word/client.js';
import { Channel, omml } from './channel.js';
import { checkWordInsert, inspectWordSelection, sameWordEquation, wordMatch } from '../../src/word/verify.js';

test('Word может записать математический ∗ как * только в наблюдавшемся направлении', async () => {
  const expected = omml('\\frac{u\\ast v}{5}');
  const received = expected.replace('∗', '*');
  assert.notEqual(expected, received);
  assert.equal(wordMatch(expected, received), 'asterisk');
  assert.equal(wordMatch(expected, expected), 'exact');
  assert.equal(wordMatch(received, expected), null);
  assert.equal(wordMatch(expected.replace('∗', '⋆'), received), null);
  assert.equal(wordMatch(expected, received.replace('>v<', '>p<')), null);
  const literal = omml('\\text{u∗v}');
  assert.equal(wordMatch(literal, literal.replace('∗', '*')), null);
  const special = expected.replace('<m:t>∗', '<m:rPr><m:lit/></m:rPr><m:t>∗');
  assert.equal(wordMatch(special, special.replace('∗', '*')), null);
  const matrix = omml('\\begin{matrix}p&u\\ast v\\end{matrix}');
  assert.equal(wordMatch(matrix, matrix.replace('∗', '*')), 'asterisk');
  const webview = new Channel(), client = createWordClient({ webview });
  const read = client.selection();
  webview.select('caret');
  const { revision } = await read;
  const writing = client.insert({ revision, omml: expected });
  webview.select('equation', { omml: received });
  const actual = await writing;
  assert.equal(actual.normalizedAsterisk, true);
  assert.equal(actual.omml, received);
  client.dispose();
});

test('ответ с прежним числителем, цветом или отличающейся структурой не подтверждает замену', async () => {
  const webview = new Channel(), client = createWordClient({ webview });
  const x = omml('\\frac{x}{5}');
  const colored = x.replace('<m:r>', '<m:r><w:rPr><w:color w:val="245BBC"/></w:rPr>');
  const bold = x.replace('<m:r>', '<m:r><m:rPr><m:sty m:val="b"/></m:rPr>');
  for (const [sent, received] of [
    [omml('\\frac{z}{5}'), x], [colored, x], [x, colored], [bold, x],
    [omml('\\frac{1}{23}'), omml('\\frac{12}{3}')], [omml('y^2'), omml('y_2')],
    [omml('\\overline{x}'), omml('\\underline{x}')],
  ]) {
    const read = client.selection();
    webview.select('equation', { omml: x });
    const { revision } = await read;
    const write = client.insert({ revision, omml: sent });
    webview.select('equation', { omml: received });
    await assert.rejects(write, /проверьте документ.*верхняя команда.*FormulaWeave/);
    assert.equal(client.state.status, 'error');
    await assert.rejects(client.insert({ revision, omml: sent }), /Заново/);
  }
  const split = omml('x-2');
  const natural = split.replace(/<m:r>.*<\/m:r>/,
    '<m:r><w:rPr><w:rFonts w:ascii="Cambria Math"/></w:rPr><m:t>x-2</m:t></m:r>');
  assert.equal(sameWordEquation(split, natural), true);
  assert.equal(sameWordEquation(colored, colored.replace('245BBC', '245bbc')), true);
  assert.equal(sameWordEquation(x, '<broken'), false);
  const empty = omml('x').replace(/<m:r>.*<\/m:r>/, '');
  assert.equal(wordMatch(empty, empty), null);
  client.dispose();
});

test('Сверка отличает служебные свойства Word от пропущенных фрагментов формулы', () => {
  const sum = omml('\\sum_{k=1}^{8}k');
  const run = '<m:r><m:t>9</m:t></m:r>';
  assert.equal(wordMatch(sum, sum.replace('</m:nary>', run + '</m:nary>')), null);
  const lang = sum.replace('<m:r>', '<m:r w:rsidR="0"><w:rPr><w:lang w:val="ru-RU"/><w:noProof/></w:rPr>');
  assert.equal(wordMatch(sum, lang), 'exact');
  assert.equal(wordMatch(sum, lang.replace('<w:noProof/>', '<w:noProof>' + run + '</w:noProof>')), null);
  const under = omml('\\underline{x}');
  const omitted = under.replace('<m:pos m:val="bot"/>', '');
  assert.notEqual(omitted, under);
  assert.equal(wordMatch(under, omitted), 'exact');
  assert.equal(wordMatch(under, under.replace('"bot"', '"other"')), null);
  const matrix = omml('\\begin{matrix}1&\\\\3&4\\end{matrix}');
  const columns = '<m:mcs><m:mc><m:mcPr><m:count m:val="2"/><m:mcJc m:val="center"/></m:mcPr></m:mc></m:mcs>';
  const annotated = matrix.replace('<m:m>', '<m:m><m:mPr>' + columns + '</m:mPr>');
  assert.notEqual(matrix, annotated);
  assert.equal(wordMatch(matrix, annotated), 'exact');
  for (const invalid of [
    annotated.replace('m:val="2"', 'm:val="3"'), annotated.replace('"center"', '"other"'),
    annotated.replace(columns, columns + columns), annotated.replace('</m:mcs>', run + '</m:mcs>'),
    annotated.replace('</m:mcPr>', run + '</m:mcPr>'),
    annotated.replace('m:val="2"/>', 'm:val="2">' + run + '</m:count>'),
    annotated.replace('<m:mr>', '<m:mr><m:mrPr>' + run + '</m:mrPr>'),
  ]) assert.equal(wordMatch(matrix, invalid), null);
});

test('мост запускается только в главном окне локальной надстройки', () => {
  const page = { chrome: { webview: new Channel() }, location: {} };
  page.top = page;
  const entry = 'https://formulaweave.invalid/index.html';
  for (const href of ['file:///index.html', 'http://formulaweave.invalid/index.html',
    'https://example.invalid/', entry + '?query', entry + '#x']) {
    page.location.href = href;
    assert.equal(wordWebView(page), null);
  }
  page.location.href = entry;
  assert.equal(wordWebView(page), page.chrome.webview);
  page.top = {};
  assert.equal(wordWebView(page), null);
  page.top = page;
  page.chrome.webview = {};
  assert.equal(wordWebView(page), null);
});

test('без WebView2 клиент не создаёт соединение и не отправляет команды', async () => {
  const client = createWordClient({ webview: null });
  assert.equal(client.state.status, 'unavailable');
  await assert.rejects(client.selection(), /надстройке/);
  await assert.rejects(client.insert(), /надстройке/);
  client.dispose();
  client.dispose();
  assert.throws(() => createWordClient({ timeoutMs: Infinity }), /ожидания/);
});

test('обновление привязки, старые id, повторная правка и отсутствие токенов в уведомлениях', async () => {
  const webview = new Channel(), states = [];
  const client = createWordClient({ webview, onState: state => states.push(state) });
  const first = client.selection();
  assert.equal(webview.sent[0].action, 'selection');
  assert.equal(typeof webview.sent[0].id, 'string');
  assert.deepEqual(Object.keys(webview.sent[0]).sort(), ['action', 'id', 'version']);
  await assert.rejects(client.selection(), /Дождитесь/);
  webview.select('caret');
  const caret = await first;
  const second = client.selection();
  webview.reply({ ok: false, error: 'Просроченный ответ' }, webview.sent[0].id);
  assert.equal(client.state.status, 'reading');
  webview.select('equation', { omml: omml('x') });
  const selected = await second;
  assert.ok(Object.isFrozen(selected));
  assert.equal(selected.omml, omml('x'));
  assert.equal(selected.token, undefined);
  await assert.rejects(client.insert({ revision: caret.revision, omml: omml('v') }), /Заново/);
  await assert.rejects(client.insert({ revision: selected.revision, omml: ' ' }), /непустая/);
  assert.equal(webview.sent.length, 2);
  const write = client.insert({ revision: selected.revision, omml: omml('z'), replaceText: true });
  assert.deepEqual(webview.sent[2], {
    version: 1, id: webview.sent[2].id, action: 'replace', windowId: 'w1', documentId: 'd1', token: 'token.2', omml: omml('z'),
  });
  await assert.rejects(client.insert({ revision: selected.revision, omml: omml('k') }), /Дождитесь/);
  webview.select('equation', { omml: omml('z') });
  const updated = await write;
  const edit = client.insert({ revision: updated.revision, omml: omml('w') });
  assert.equal(webview.sent.at(-1).token, 'token.3');
  webview.select('equation', { omml: omml('w') });
  await edit;
  client.dispose();
  assert.deepEqual(states.map(s => s.status), [
    'reading', 'ready', 'reading', 'ready', 'inserting', 'ready', 'inserting', 'ready', 'closed',
  ]);
  assert.doesNotMatch(JSON.stringify(states), /token|omml|oMath/);
  assert.equal(webview.listeners.size, 0);
});

test('замена текста требует логического true, отказ хоста аннулирует привязку', async () => {
  const webview = new Channel(), client = createWordClient({ webview });
  const read = client.selection();
  webview.select('text', { text: 'короткий текст' });
  const response = await read;
  for (const flag of [false, 'true', 1]) {
    await assert.rejects(client.insert({ revision: response.revision, omml: omml('x'), replaceText: flag }), /Подтвердите/);
  }
  assert.equal(webview.sent.length, 1);
  const write = client.insert({ revision: response.revision, omml: omml('x'), replaceText: true });
  assert.equal(webview.sent.at(-1).replaceText, true);
  webview.reply({ ok: false, error: 'Документ или выделение изменилось.' });
  await assert.rejects(write, /выделение изменилось/);
  assert.equal(client.state.status, 'error');
  await assert.rejects(client.insert({ revision: response.revision, omml: omml('x'), replaceText: true }), /Заново/);
  assert.equal(webview.sent.length, 2);
  client.dispose();
});

test('неизвестное состояние, посторонняя структура или повреждённый ответ блокируют запись', async () => {
  const webview = new Channel(), client = createWordClient({ webview });
  for (const invalid of [
    { version: 2 }, { version: null }, { version: '1' }, { action: 'future' },
    { kind: 'equation', omml: '<bad' }, { kind: 'field' }, { kind: 'text', text: 'a\rb' }, { kind: 'text', text: 'q'.repeat(8193) },
    { kind: 'equation' }, { kind: 'equation', omml: 'z'.repeat(262145) },
    { token: null }, { ok: 'true' }, { ok: false, error: { code: 'error' } },
  ]) {
    const read = client.selection();
    webview.select('caret', invalid);
    await assert.rejects(read, /некорректное/);
    assert.equal(client.state.status, 'error');
  }
  const read = client.selection();
  webview.select('unsupported', { reason: 'Курсор стоит на границе формулы.' });
  const unsupported = await read;
  assert.match(unsupported.reason, /границе/);
  await assert.rejects(client.insert({ revision: unsupported.revision, omml: omml('x') }), /Заново/);
  const again = client.selection();
  webview.select('caret');
  const caret = await again;
  const insert = client.insert({ revision: caret.revision, omml: omml('x') });
  webview.select('text', { text: 'неожиданный ответ' });
  await assert.rejects(insert, /проверьте документ/);
  client.dispose();
});

test('после таймаута нет автоповтора, запоздалый ответ не возвращает доступ к вставке', async () => {
  const webview = new Channel(), client = createWordClient({ webview, timeoutMs: 20 });
  await assert.rejects(client.selection(), /не ответил/);
  webview.select('caret');
  assert.equal(client.state.status, 'error');
  const read = client.selection();
  webview.select('caret');
  const point = await read;
  await assert.rejects(client.insert({ revision: point.revision, omml: omml('x') }), /проверьте документ/);
  webview.select('equation', { omml: omml('x') });
  await assert.rejects(client.insert({ revision: point.revision, omml: omml('x') }), /Заново/);
  assert.equal(webview.sent.length, 3);
  const pending = client.selection();
  client.dispose();
  await assert.rejects(pending, /закрыто/);
  assert.equal(client.state.status, 'closed');
});

test('исключение канала не раскрывает технические подробности и не оставляет запрос активным', async () => {
  const webview = new Channel();
  webview.postMessage = () => { throw new Error('private data'); };
  const client = createWordClient({ webview });
  await assert.rejects(client.selection(), /Не удалось связаться/);
  assert.doesNotMatch(client.state.message, /private data/);
  assert.equal(client.state.status, 'error');
  client.dispose();
});

test('ошибка отображения при отправке не приводит к скрытой записи', async () => {
  const webview = new Channel();
  const client = createWordClient({ webview, onState(state) {
    if (state.status === 'inserting') throw new Error('render failed');
  } });
  const selection = client.selection();
  webview.select('caret');
  const { revision } = await selection;
  await assert.rejects(client.insert({ revision, omml: omml('x') }), /не отправлена/);
  assert.equal(webview.sent.length, 1);
  assert.equal(client.state.status, 'error');
  client.dispose();
});

test('До отправки Word клиент отличает незаполненные аргументы от пустых ячеек', async t => {
  const webview = new Channel(), client = createWordClient({ webview, timeoutMs: 200 });
  t.after(() => client.dispose());
  const pending = client.selection();
  webview.select('caret');
  const { revision } = await pending;
  const fraction = omml('\\frac{x}{y}');
  const den = /<m:den>.*?<\/m:den>/;
  const bad = [
    fraction.replace(den, ''), fraction.replace(den, '<m:den/>'),
    fraction.replace(/<m:num>.*?<\/m:num>/, '<m:num/>'),
    fraction.replace('</m:oMath>', '<m:future/></m:oMath>'),
    fraction.replace(den, '<m:den><m:future><m:r><m:t>y</m:t></m:r></m:future></m:den>'),
    omml('x^2').replace(/<m:sup>.*?<\/m:sup>/, '<m:sup/>'),
    omml('\\sqrt{x}').replace(/<m:e>.*?<\/m:e>/, '<m:e/>'),
    omml('\\begin{matrix}1&\\frac{x}{y}\\end{matrix}').replace(den, '<m:den/>'),
    ...['', ' ', '\u00a0', '\u200B\u2060\uFEFF'].map(blank => fraction.replace('>y<', '>' + blank + '<')),
  ];
  for (const xml of bad) {
    await assert.rejects(client.insert({ revision, omml: xml }), /структура/);
    assert.deepEqual(webview.sent.map(item => item.action), ['selection']);
  }
  const matrix = omml('\\begin{matrix}1&\\\\&4\\end{matrix}');
  const write = client.insert({ revision, omml: matrix });
  assert.equal(webview.sent.at(-1).action, 'insert');
  webview.select('equation', { omml: matrix });
  assert.equal((await write).outcome.receiver.check, 'readback');
});

test('Версия ответа с текущим id проверяется и после отправки записи', async t => {
  const webview = new Channel(), client = createWordClient({ webview });
  t.after(() => client.dispose());
  const pending = client.selection();
  webview.select('caret');
  const { revision } = await pending;
  const xml = omml('x');
  await assert.rejects(client.insert({ revision, omml: xml, version: 2 }));
  await assert.rejects(client.insert({ revision, omml: '<broken' }));
  assert.equal(webview.sent.length, 1);
  const write = client.insert({ revision, omml: xml });
  webview.select('equation', { omml: xml, version: 2 });
  await assert.rejects(write, /Не удалось подтвердить вставку/);
  assert.equal(client.state.status, 'error');
  await assert.rejects(client.insert({ revision: client.state.revision, omml: xml }), /Заново/);
  assert.equal(webview.sent.length, 2);
});

test('У левого индекса заполнена хотя бы одна позиция, у суммы с пределами есть операнд', () => {
  const x = '<m:r><m:t>x</m:t></m:r>';
  const pre = omml('x').replace(x, '<m:sPre><m:sub/><m:sup/><m:e>' + x + '</m:e></m:sPre>');
  const invisible = '<m:d><m:dPr><m:begChr m:val=""/><m:endChr m:val=""/></m:dPr><m:e/></m:d>';
  assert.throws(() => checkWordInsert(pre), /структура/);
  assert.throws(() => checkWordInsert(pre.replace('<m:sub/>', '<m:sub>' + invisible + '</m:sub>')), /структура/);
  for (const tag of ['sub', 'sup']) {
    const single = pre.replace('<m:' + tag + '/>', '<m:' + tag + '>' + x + '</m:' + tag + '>');
    checkWordInsert(single);
    assert.throws(() => checkWordInsert(single.replace('>x<', '>\u200B<')), /структура/);
  }
  for (const expression of ['\\sum_{1}^{n}x', '\\sum_{1}x']) {
    const sum = omml(expression).replace('<m:e>' + x + '</m:e>', '<m:e/>');
    assert.throws(() => checkWordInsert(sum), /структура/);
    const detached = sum.replace('</m:oMath>', x + '</m:oMath>');
    checkWordInsert(detached);
    assert.throws(() => checkWordInsert(detached.replace(x, invisible)), /структура/);
    assert.throws(() => checkWordInsert(sum.replace('<m:e/>', '<m:e>' + invisible + '</m:e>')), /структура/);
    assert.throws(() => checkWordInsert(detached.replace('>x<', '>\u2060<')), /структура/);
  }
});

test('Неизвестное содержимое выделения снимает привязку. Потеря argPr требует подтверждения', async t => {
  const webview = new Channel(), client = createWordClient({ webview, timeoutMs: 200 });
  t.after(() => client.dispose());
  const xml = omml('x');
  const previous = client.selection();
  webview.select('caret');
  const { revision } = await previous;
  for (const fragment of ['<m:future/>', '<m:argPr><m:future/></m:argPr>']) {
    const read = client.selection();
    webview.select('equation', { omml: xml.replace('</m:oMath>', fragment + '</m:oMath>') });
    await assert.rejects(read, /некорректное/);
    assert.equal(client.state.status, 'error');
    await assert.rejects(client.insert({ revision, omml: xml, confirmWarnings: true }), /Заново/);
  }
  const read = client.selection();
  const annotated = xml.replace('<m:r>', '<m:argPr/><m:r>');
  webview.select('equation', { omml: annotated });
  const result = await read;
  assert.equal(client.state.status, 'review');
  assert.match(result.warnings.join(' '), /argPr/);
  for (const confirmWarnings of [undefined, 'true', false]) {
    await assert.rejects(client.insert({ revision: result.revision, omml: xml, confirmWarnings }), /подтвердите/);
  }
  assert.ok(webview.sent.every(item => item.action === 'selection'));
  const write = client.insert({ revision: result.revision, omml: xml, confirmWarnings: true });
  assert.equal(webview.sent.at(-1).action, 'replace');
  assert.equal('confirmWarnings' in webview.sent.at(-1), false);
  webview.select('equation', { omml: annotated });
  await assert.rejects(write, /Не удалось подтвердить вставку/);
});

test('Ошибки порядка, атрибутов строк матрицы и показателя корня не подтверждают запись', async t => {
  const webview = new Channel(), client = createWordClient({ webview });
  t.after(() => client.dispose());
  const fraction = omml('\\frac{x}{y}');
  const matrix = omml('\\begin{matrix}x&y\\end{matrix}');
  const root = omml('\\sqrt{x}');
  const hidden = root.replace(/<m:deg\/>|<m:deg><\/m:deg>/, '');
  assert.notEqual(root, hidden);
  checkWordInsert(hidden);
  assert.deepEqual(inspectWordSelection(hidden), []);
  assert.equal(wordMatch(root, hidden), 'exact');
  for (const [sent, received] of [
    [fraction, fraction.replace(/(<m:num>.*?<\/m:num>)(<m:den>.*?<\/m:den>)/, '$2$1')],
    [matrix, matrix.replace('<m:mr>', '<m:mr m:future="2">')],
    [matrix, matrix.replace('<m:mr>', '<m:mr version="2">')],
    [root, hidden.replace(/<m:radPr>.*?<\/m:radPr>/, '')],
    [root, hidden.replace('m:val="1"', 'm:val="0"')],
  ]) {
    assert.throws(() => checkWordInsert(received), /структура/);
    assert.throws(() => inspectWordSelection(received));
    assert.equal(wordMatch(sent, received), null);
    const read = client.selection();
    webview.select('caret');
    const { revision } = await read;
    const write = client.insert({ revision, omml: sent });
    webview.select('equation', { omml: received });
    await assert.rejects(write, /Не удалось подтвердить вставку/);
    assert.equal(client.state.status, 'error');
  }
});

test('Клиент объясняет предел разбора OMML при чтении, записи и сверке', async t => {
  const webview = new Channel(), client = createWordClient({ webview });
  t.after(() => client.dispose());
  const atLimit = omml('x').padEnd(131072);
  const large = atLimit + ' ';
  checkWordInsert(atLimit);
  assert.throws(() => checkWordInsert(large), /131072/);
  const initial = client.selection();
  webview.select('equation', { omml: large });
  await assert.rejects(initial, /131072/);
  const read = client.selection();
  webview.select('caret');
  const { revision } = await read;
  await assert.rejects(client.insert({ revision, omml: large }), /131072/);
  assert.ok(webview.sent.every(item => item.action === 'selection'));
  const write = client.insert({ revision, omml: atLimit });
  webview.select('equation', { omml: large });
  await assert.rejects(write, /Не удалось подтвердить вставку.*131072/);
  assert.equal(client.state.status, 'error');
});
