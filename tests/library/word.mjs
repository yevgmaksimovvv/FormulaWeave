import assert from 'node:assert/strict';
import {parseFormula} from '../../src/core/index.js';

// Only the channel and a user-selected JSON destination are synthetic. The
// installed library, editor, Word client and copy provider are the real ones.
export function installHost() {
  const channel = new EventTarget();
  channel.calls = [];
  channel.postMessage = message => {
    channel.calls.push(structuredClone(message));
    const reply = message.action === 'selection' ? {kind:'caret'} : {kind:'equation', omml:message.omml};
    const data = {version:1, id:message.id, action:message.action, windowId:'w1', documentId:'d1',
      ...(message.token ? {previousToken:message.token} : {}), ok:true, token:'test-token-' + channel.calls.length, ...reply};
    queueMicrotask(() => channel.dispatchEvent(new MessageEvent('message', {data})));
  };
  window.chrome ??= {};
  Object.defineProperty(window.chrome, 'webview', {value:channel});
  window.showSaveFilePicker = async () => {
    let written = '';
    return {
      name:'test.json', getFile:async () => new Blob([written]),
      createWritable:async () => ({
        write:async text => {written = text;},
        close:async () => {window.backup = written;},
      }),
    };
  };
}

async function copyAfterWarning(ui, target, risk) {
  const {page, find, press, click} = ui;
  const writes = () => page.evaluate(() => navigator.clipboard.writes);
  const before = await writes();
  await find('#target').selectOption(target);
  await press('Alt+1', 'Control+c');
  await find('#dialog[open]').waitFor();
  assert.match(await find('#dialogBody').innerText(), risk);
  assert.deepEqual(await writes(), before);
  const prepared = await find('#dialog textarea').inputValue();
  await click('#dialog .primary');
  assert.deepEqual(await writes(), [...before, prepared]);
  return prepared;
}

export async function wordAndLibrary(ui) {
  const {page, find, click, press} = ui;
  const action = find('#word-insert');
  const calls = () => page.evaluate(() => window.chrome.webview.calls);
  const draft = () => page.evaluate(() => window.testEditor.getDraft());
  const source = '  x  ';
  await find('#format').selectOption('latex');
  await ui.set(source);
  await click('.fw-style-toggle');
  await click('[data-variant=bold]');
  await click('[data-color="#245BBC"]');
  const before = await draft();
  await page.evaluate(() => {window.initialKey = window.testEditor.getDraftKey();});
  assert.equal(before.context, null);
  assert.equal(await action.innerText(), 'Применить в Word');
  assert.deepEqual(before.warnings, []);
  assert.equal((await calls()).length, 1);
  await action.click();
  await ui.message(/Уравнение вставлено/);
  assert.equal((await calls()).length, 2);
  const bound = await draft();
  assert.equal(bound.revision, before.revision);
  assert.ok(await page.evaluate(() => window.initialKey === window.testEditor.getDraftKey()));
  assert.match(bound.context, /^word\./);
  assert.deepEqual(bound.tree, before.tree);
  const sent = (await calls())[1];
  assert.equal(sent.action, 'insert');
  assert.equal(sent.token, 'test-token-1');
  assert.match(sent.omml, /m:val="b".*w:val="245BBC".*<m:t>x<\/m:t>/);
  await ui.save('Знак из Word');
  await click('.fw-reset');
  assert.equal((await draft()).context, bound.context);
  assert.equal(await ui.source(), source);
  await press('Alt+1', 'Control+z');
  assert.equal((await draft()).context, bound.context);
  assert.ok(await page.evaluate(() => window.initialKey === window.testEditor.getDraftKey()));
  await press('End', 'Shift+ArrowLeft', '5');
  assert.equal((await draft()).context, bound.context);
  assert.equal(await ui.source(), '\\textcolor[HTML]{245BBC}{\\mathbf{5}}');
  await ui.library();
  await click('.fw-transfer button:nth-child(2)');
  await ui.message(/копия сохранена/);
  const file = await page.evaluate(() => window.backup);
  assert.doesNotMatch(file, /word\.|test-token|context|revision/);
  assert.deepEqual(JSON.parse(file).items, [
    {name:'Знак из Word', format:'latex', source, variant:'bold', color:'#245BBC'},
  ]);
  await ui.insert();
  await ui.confirm();
  assert.equal((await draft()).context, null);
  assert.equal(await find('[data-variant=bold]').getAttribute('aria-pressed'), 'true');
  await press('Alt+1', 'Control+z');
  assert.equal((await draft()).context, bound.context);
  await press('Control+y');
  assert.equal((await draft()).context, null);
  await action.click();
  assert.equal(await action.innerText(), 'Подтвердить замену');
  await ui.message(/открыт отдельно/);
  assert.equal((await calls()).length, 2);
  const word = await copyAfterWarning(ui, 'word', /Word может заменить жирное начертание/);
  assert.match(word, /display="inline".*mathcolor="#245BBC".*mathvariant="bold">𝐱<\/mi>/);
  assert.deepEqual(parseFormula(word,'mathml').tree, (await draft()).tree);
  const docs = await copyAfterWarning(ui, 'docs', /могут потерять жирное начертание/);
  assert.equal(docs, '\\(\\textcolor[HTML]{245BBC}{\\mathbf{x}}\\)');
  assert.equal((await calls()).length, 2);

  const stack = '\\sum_{\\substack{t\\\\w}}^m a';
  await click('#clear');
  await find('#format').selectOption('latex');
  await ui.set(stack);
  await click('[data-variant=bold-italic]');
  await click('[data-color="#245BBC"]');
  await press('Alt+1');
  const selected = await find('#editor').evaluate(field => {
    for (let i=0; i<field.lastOffset; i++) {
      if (field.getValue([i,i+1],'latex') !== 'w') continue;
      field.selection = {ranges:[[i,i+1]], direction:'forward'};
      return field.getValue(field.selection, 'latex');
    }
  });
  assert.equal(selected, 'w');
  await press('Backspace');
  const empty = async () => {
    assert.ok(await action.isDisabled());
    assert.ok(await find('#copy').isDisabled());
    assert.ok(await find('.fw-save').isDisabled());
    assert.match(await find('#warning').innerText(), /строку 2/);
    const tree = parseFormula(await ui.source(), 'latex').tree;
    assert.deepEqual(tree.sub.rows[1], [{type:'row',children:[]}]);
  };
  await empty();
  await press('Control+c');
  assert.deepEqual(await page.evaluate(() => navigator.clipboard.writes), [word,docs]);
  assert.equal((await calls()).length, 2);
  await press('h');
  assert.ok(await action.isEnabled());
  await press('Control+z');
  await empty();
  await press('Control+y');
  const edited = await page.evaluate(() => window.testEditor.getAppearance());
  assert.equal(edited.variant, 'bold-italic');
  assert.equal(edited.color, '#245BBC');
  assert.deepEqual(parseFormula(edited.base.source,'latex').tree, parseFormula(stack.replace('w','h'),'latex').tree);
  await ui.save('Условия суммы');
  await ui.library();
  await ui.insert();
  await action.click();
  assert.equal(await action.innerText(), 'Подтвердить замену');
  await action.click();
  await ui.message(/Замена в Word/);
  const changed = (await calls())[2];
  assert.equal(changed.token, 'test-token-2');
  assert.match(changed.omml, /<m:sub><m:eqArr>.*<m:t>t<\/m:t>.*<\/m:e><m:e>.*<m:t>h<\/m:t>.*<\/m:eqArr><\/m:sub>/);
  for (const [, run] of changed.omml.matchAll(/<m:r>(.*?)<\/m:r>/gs)) {
    assert.match(run, /m:val="bi".*w:val="245BBC"/);
  }
  // A root draws its own radical sign. Its color is not proved by the run
  // check, so inserting into a fresh caret must still require confirmation.
  await click('#word-selection');
  await ui.message(/Точка вставки/);
  await page.evaluate(() => window.testEditor.setDraft('\\sqrt{x}', 'latex'));
  await click('[data-color="#245BBC"]');
  assert.match((await draft()).warnings.join(' '), /структур/);
  const pending = (await calls()).length;
  await action.click();
  assert.equal(await action.innerText(), 'Подтвердить вставку');
  assert.equal((await calls()).length, pending);
  await action.click();
  await ui.message(/Уравнение вставлено/);
  assert.equal((await calls()).length, pending+1);
  assert.match((await calls()).at(-1).omml, /<m:rad>.*w:val="245BBC".*<m:t>x<\/m:t>.*<\/m:rad>/);
  console.log('Привязка оформленного черновика Word, независимая копия, Ctrl+C и многострочные условия OK');
}
