import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {freshProfile,run} from '../library/driver.mjs';
import {palette,painted} from '../library/contrast.mjs';
import {types} from '../../src/files/model.js';
import {mathML,office} from '../../src/core/xml.js';
import {setupPicker,scenarios} from './picker.mjs';

const trigger = '.ff-trigger', dialog = '.ff-dialog';
const open = '.ff-modes button:first-child', save = '.ff-modes button:last-child';
const choose = '.ff-input button', format = '.ff-picker select', content = '.ff-source textarea';
const agree = '.ff-consent input', submit = '.ff-footer .primary', cancel = '.ff-footer button:first-child';
const error = '.ff-feedback.ff-error';
const formula = '\\frac{\\sqrt{p+3}}{q-5}';
const annotated = '<?xml version="1.0" encoding="UTF-8"?>\n<math xmlns="'+mathML+'">' +
  '<semantics><mfrac><mi>p</mi><mi>q</mi></mfrac>' +
  '<annotation encoding="StarMath 5.0">p over q</annotation></semantics></math>';
const grouped = '<m:oMath xmlns:m="'+office+'"><m:box><m:e><m:r><m:t>v</m:t></m:r></m:e></m:box></m:oMath>';

function focused(ui, selector) {
  return ui.find(selector+':focus').waitFor();
}

async function upload(ui, name, input, keyboard=false) {
  const chooser = ui.page.waitForEvent('filechooser');
  if (keyboard) await ui.press('Enter');
  else await ui.click(choose);
  await (await chooser).setFiles({name, mimeType:'text/plain', buffer:Buffer.from(input)});
  await ui.find('.ff-output[aria-busy=false]').waitFor({state:'attached'});
}

async function fit(ui) {
  for (const [width,height] of [[180,720],[320,720],[420,760],[575,400],[740,640],[1149,800]]) {
    await ui.page.setViewportSize({width,height});
    assert.deepEqual(await ui.page.evaluate(() => {
      const dialog = document.querySelector('.ff-dialog');
      return [document.documentElement.scrollWidth-innerWidth, dialog.scrollWidth-dialog.clientWidth];
    }),[0,0],'Переполнение окна файла при ширине ' + width);
  }
  await ui.page.setViewportSize({width:320,height:720});
}

const equation = '\uFEFF\\documentclass{article}\r\n\\begin{document}\r\n' +
  '% Пояснение\r\n\\begin{equation}\r\n  x^2 + x^2  \\label{first} % x^2\r\n' +
  '\\end{equation}\r\n\\ref{first}\r\n\\end{document}\r\n';
const corrected = equation.replace('x^2 + x^2','x^2 + x^3');

// A textarea normalizes line endings. Compare the downloaded bytes separately.
async function checkText(ui, text) {
  const box = ui.find(content);
  assert.ok(await box.evaluate(el=>el.readOnly));
  const visible = value => value.replace(/^\uFEFF/,'').replaceAll('\r\n','\n');
  assert.equal(visible(await box.inputValue()),visible(text));
}

async function changeSecond(ui) {
  const {find,click} = ui;
  await checkText(ui,equation);
  assert.equal(await find('.ff-target').inputValue(),'');
  assert.equal(await find('.ff-target option').count(),3);
  assert.ok(await find(submit).isDisabled());
  await find('.ff-target').selectOption('1');
  const end = await find(content).evaluate(el => el.selectionEnd);
  assert.ok((await find('.ff-target option:checked').innerText()).endsWith('позиция ' + end));
  assert.equal((await find(content).inputValue()).slice(end-1,end),'2');
  await find('.ff-digit').fill('3');
  await click('.ff-change');
  await checkText(ui,corrected);
  assert.equal(await find(submit).innerText(),'Сохранить копию .tex');
}

async function equationCopy(ui) {
  const {find,click,page} = ui;
  await click(trigger);
  await click(open);
  await upload(ui,'пример.tex',equation);
  await fit(ui);
  await ui.audit('file-equation-320');
  await changeSecond(ui);
  await click('.ff-undo');
  await checkText(ui,equation);
  assert.ok(await find(submit).isDisabled());
  await click('.ff-redo');
  await checkText(ui,corrected);
  const pending = page.waitForEvent('download');
  await click(submit);
  const file = await pending;
  assert.equal(file.suggestedFilename(),'FormulaWeave-copy.tex');
  const bytes = await readFile(await file.path());
  assert.deepEqual(bytes,Buffer.from(corrected));
  assert.equal(await ui.source(),formula);

  await click(trigger);
  await click(open);
  await upload(ui,file.suggestedFilename(),bytes);
  await checkText(ui,corrected);
  assert.equal(await find('.ff-target option').count(),3);
  assert.ok(await find(submit).isDisabled());
  const partial = '\uFEFF% 𝑥\r\n\\begin{align}f(x)&=1\\label{a}\\\\\r\ng(x)&=\\eqref{a}\\notag';
  const complete = partial+'\\end{align}';
  await upload(ui,'неполный.tex',partial);
  await checkText(ui,partial);
  assert.ok(await find(submit).isDisabled());
  await find('.ff-repair').fill('\\end{align}');
  await click('.ff-change');
  await checkText(ui,complete);
  assert.ok(await find(submit).isEnabled());
  await click('.ff-undo');
  await checkText(ui,partial);
  await click('.ff-redo');
  await checkText(ui,complete);
  await upload(ui,'строки.tex',complete);
  await find('.ff-target').selectOption('1');
  await find('.ff-digit').fill('z');
  await click('.ff-change');
  await checkText(ui,complete.replace('g(x)','g(z)'));
  const blocked = equation.replace('\\ref','\\unknown{a}\\ref');
  await upload(ui,'макрос.tex',blocked);
  await checkText(ui,blocked);
  assert.equal(await find('.ff-change:enabled').count(),0);
  assert.ok(await find(submit).isDisabled());
  await click(cancel);
  assert.equal(await ui.source(),formula);
  const branches = '\\begin{cases}1&x>0\\\\0&x<0\\end{cases}';
  for (const cases of [branches, '\\[' + branches + '\\]', branches.replace('1&','\\mathbf{x}&'),
      branches.replace('1&','f(x)&')]) {
    await click(trigger);
    await click(open);
    await upload(ui,'ветви.tex',cases);
    if (cases.includes('f(x)')) await click('.ff-as-formula');
    assert.equal(await find(submit).innerText(),'Открыть в редакторе');
    if (await find(agree).count()) await find(agree).check();
    await click(submit);
    assert.equal(await ui.source(),cases);
    await ui.press('Control+z');
    assert.equal(await ui.source(),formula);
  }
  console.log('Reopened .tex copy with one changed byte and preserved reference OK');
}

async function browser(ui) {
  const {find,click,page,press} = ui;
  // Keep Playwright's interception enabled between requests. A keyboard
  // activation can beat the protocol subscription of a one-shot listener.
  const multiple = [];
  page.on('filechooser',chooser=>multiple.push(chooser.isMultiple()));
  await ui.widths();
  await page.setViewportSize({width:320,height:720});
  await press('Alt+2','Shift+Tab');
  await focused(ui,trigger);
  await press('Enter');
  await focused(ui,choose);
  assert.ok(await find(save).isDisabled());
  await ui.audit('file-open-320');
  await fit(ui);
  await press('Escape');
  await focused(ui,trigger);
  await press('Space');
  await focused(ui,choose);
  await upload(ui,'макет.mml','\uFEFF'+annotated,true);
  await focused(ui,choose);
  assert.equal(await ui.source(),'');
  assert.equal(await find(content).inputValue(),annotated);
  assert.ok(await find(content).evaluate(el=>el.readOnly));
  assert.ok(await find(submit).isDisabled());
  assert.match(await find('.ff-feedback').textContent(),/предупреждения/);
  assert.match(await find(agree).evaluate(el=>document.getElementById(el.getAttribute('aria-describedby'))?.textContent),/аннотации/);
  await ui.audit('file-check-320');
  await fit(ui);
  await press('Tab','Tab');
  await focused(ui,agree);
  await press('Space','Tab','Tab');
  await focused(ui,submit);
  await press('Enter');
  await focused(ui,'#editor');
  assert.match(await ui.source(),/frac/);
  assert.match(await find('#warning').textContent(),/аннотации/);
  assert.ok(await find('#notification').isHidden());
  await press('Control+z');
  assert.equal(await ui.source(),'');
  await press('Control+y');
  await click('#original');
  assert.equal(await ui.source(),annotated);
  await press('Alt+1','End','ArrowRight','+','7');
  assert.match(await ui.source(),/\+7/);
  await ui.widths();

  await click('#clear');
  await find('#format').selectOption('latex');
  await ui.set(formula);
  await click(trigger);
  await focused(ui,format);
  await find(format).selectOption('latex');
  await ui.audit('file-save-1149');
  assert.equal(await page.getByRole('button', { name: 'Сохранить файл', exact: true })
    .and(page.locator('.ff-footer .primary')).innerText(), 'Сохранить файл');
  await fit(ui);
  for (const colorScheme of ['dark','light']) {
    await page.emulateMedia({forcedColors:'active',colorScheme});
    const colors = await palette(page);
    assert.match(await find('.ff-modes [aria-pressed=true]').evaluate(el=>getComputedStyle(el).textDecorationLine),/underline/);
    await painted(ui,'file-preview-'+colorScheme,'.ff-expression math',colors.CanvasText);
    await ui.audit('file-contrast-'+colorScheme);
  }
  await page.emulateMedia({forcedColors:'none',colorScheme:'light'});
  await click(open);
  await click(save);
  await click(cancel);
  await focused(ui,trigger);

  for (const [type,{name,suffix}] of Object.entries(types)) {
    await click(trigger);
    await find(format).selectOption(type);
    const approved = await find(content).inputValue();
    if (await find(agree).count()) await find(agree).check();
    const pending = page.waitForEvent('download');
    await click(submit);
    const file = await pending;
    assert.equal(file.suggestedFilename(),'FormulaWeave-'+name+suffix);
    const bytes = await readFile(await file.path());
    assert.deepEqual(bytes,Buffer.from(approved));
    assert.equal(await ui.source(),formula);
    await click(trigger);
    await click(open);
    await upload(ui,'формула'+suffix,bytes);
    if (suffix === '.txt') {
      await find(format).selectOption(type==='ascii' ? 'unicodemath' : 'ascii');
      await find(format).selectOption(type);
    }
    assert.equal(await find(content).inputValue(),approved);
    if (await find(agree).count()) await find(agree).check();
    await click(submit);
    await focused(ui,'#editor');
    assert.ok(await find('#copy').isEnabled());
    await press('Control+z');
    assert.equal(await ui.source(),formula);
    await press('Control+y','Control+z');
    assert.equal(await ui.source(),formula);
  }

  await equationCopy(ui);
  await click(trigger);
  await click(open);
  await upload(ui,'одна.tex','a/b');
  assert.equal(await find('.ff-expression mfrac').count(),0);
  await upload(ui,'одна.txt','a/b');
  assert.equal(await find('.ff-expression mfrac').count(),1);
  await upload(ui,'сбой.txt','\\unknown{1}');
  await find(error).waitFor();
  await find(format).selectOption('unicodemath');
  assert.ok(await find(submit).isDisabled());
  assert.equal(await find(content).count(),0);
  for(const [name,data] of [
    ['one.tex','\\input{other}'], ['two.mml','<!DOCTYPE math><math/>'],
    ['three.xml','<math><mi href="https://example.invalid/">q</mi></math>'],
    ['four.txt',Buffer.from([0xff,0xfe,65,0])], ['five.docx','PK'], ['six.tex','x'.repeat(393220)],
  ]) {
    await upload(ui,name,data);
    await find(error).waitFor();
    assert.ok(await find(submit).isDisabled());
    assert.equal(await find(content).count(),0);
    assert.equal(await ui.source(),formula);
    assert.doesNotMatch(await find(error).textContent(),/example\.invalid|one\.tex|\.docx/);
  }
  const long = 'a+b+'.repeat(650)+'c';
  await upload(ui,'длинная.tex',long);
  assert.match(await find('.ff-warnings').textContent(),/Крупная формула/);
  assert.equal(await find(content).inputValue(),long);
  await fit(ui);
  await find(agree).check();
  await click(submit);
  await focused(ui,'#source');
  assert.equal(await ui.source(),long);
  await press('Control+z');
  assert.equal(await ui.source(),formula);
  await click(trigger);
  await click(open);
  await upload(ui,'группа.xml',grouped);
  assert.match(await find('.ff-warnings').textContent(),/группировк/);
  await find(agree).check();
  await click(submit);
  assert.match(await find('#warning').textContent(),/группировк/);
  await click(trigger);
  await find(format).selectOption('latex');
  assert.ok(await find(submit).isDisabled());
  await find(agree).check();
  await find(format).selectOption('mathml');
  assert.ok(await find(submit).isDisabled());
  await click('.ff-output summary');
  assert.equal(await find('.ff-output details textarea').inputValue(),grouped);
  await press('Escape','Alt+1','Control+z');
  assert.equal(await ui.source(),formula);
  await ui.set('\\frac{a}{}');
  await click(trigger);
  assert.ok(await find(save).isDisabled());
  await click('.ff-dialog header button');
  assert.equal(await ui.source(),'\\frac{a}{}');
  assert.ok(multiple.length && !multiple.some(Boolean));
  assert.deepEqual(await page.evaluate(()=>navigator.clipboard.writes),[]);
}

await freshProfile(profile=>run(profile,browser));
console.log('Файлы формул в браузере: пять форматов, клавиатура, axe, отказы и отмена — успешно.');

async function host(ui) {
  const {find,click,page,press} = ui;
  const {plan,result,wait,release} = scenarios(page);
  const closed = () => find(dialog).waitFor({state:'detached'});
  const settled = () => find('.ff-output[aria-busy=false]').waitFor({state:'attached'});
  const accept = async () => {if (await find(agree).count()) await find(agree).check();};
  const double = selector => find(selector).evaluate(button => {button.click(); button.click();});
  const reopen = () => page.evaluate(() => {
    document.querySelector('.ff-dialog header button')?.click();
    document.querySelector('.ff-trigger').click();
  });
  const panels = () => page.evaluate(() => {
    testEditor.openPanel('library');
    testEditor.openPanel('editor');
  });

  // One independent edit. The previous visual overrides, warning, draft
  // identity and Word/DOCX association must return together on Undo.
  {
    const chapter = {name:'chapter.tex',mimeType:'text/plain',buffer:Buffer.from('\\begin{equation}\\frac{a}{x+1}\\end{equation}')};
    await click(trigger);
    await click('.ff-search');
    const blank = {name:'FormulaWeave-copy.tex',mimeType:'text/plain',buffer:Buffer.alloc(0)};
    await find('.ff-search-files').setInputFiles([chapter,blank]);
    await find('.ff-query').fill('x+1');
    await click('.ff-find');
    await click('.ff-hit');
    await find('.ff-replacement').fill('y+1');
    await find('.ff-confirm').check();
    const blocked = await plan({name:'FORMULAWEAVE-copy.tex'});
    await find('.ff-verify').setInputFiles(chapter);
    await find(error).waitFor();
    assert.deepEqual((await result(blocked)).steps,['save','first']);
    assert.equal((await result(blocked)).options.suggestedName,'FormulaWeave-copy-2.tex');
    await find('.ff-confirm').check();
    const id = await plan({cancel:'save'});
    await find('.ff-verify').setInputFiles(chapter);
    await wait(id,'save');
    await find('.ff-confirm:enabled:not(:checked)').waitFor();
    assert.deepEqual((await result(id)).steps,['save']);
    assert.equal(await find('.ff-verify').evaluate(el=>el.files.length),0);
    await click(cancel);
    await closed();
  }
  const before = await page.evaluate(() => {
    testEditor.setDraft('u+2','latex',{context:'test-document',warnings:['Только для прежней формулы.']});
    testEditor.setAppearance({color:'#245BBC',variant:'bold'});
    window.oldKey=testEditor.getDraftKey();
    return {draft:testEditor.getDraft(), appearance:testEditor.getAppearance(), saved:JSON.stringify(localStorage)};
  });
  await click(trigger);
  await find(format).selectOption('ascii');
  assert.match(await find('.ff-warnings').textContent(),/цвет/);
  assert.match(await find('.ff-warnings').textContent(),/прежней/);
  await click('.ff-output summary');
  assert.equal(await find('.ff-output details textarea').inputValue(),'u+2');
  await click(open);
  const original = '  a/b\r\n  + \\text{радиус} ';
  const first = await plan({text:'\uFEFF'+original});
  await double(choose);
  await settled();
  assert.deepEqual((await result(first)).steps,['open','get','read']);
  assert.equal(await page.evaluate(()=>testEditor.getDraftKey()===oldKey),true);
  await double(submit);
  await closed();
  const next = await page.evaluate(()=>testEditor.getDraft());
  assert.equal(next.context,null);
  assert.equal(next.revision,before.draft.revision+1);
  assert.equal(next.source,original);
  assert.equal(next.format,'latex');
  assert.equal(next.target,before.draft.target);
  assert.deepEqual(next.warnings,[]);
  assert.equal(await page.evaluate(()=>testEditor.getAppearance()),null);
  await press('Control+z');
  const undo = await page.evaluate(()=>[testEditor.getDraft(),testEditor.getAppearance(),testEditor.getDraftKey()===oldKey]);
  assert.deepEqual(undo,[{...before.draft,revision:next.revision+1},before.appearance,true]);
  await press('Control+y');
  assert.deepEqual(await page.evaluate(()=>testEditor.getDraft()),{...next,revision:next.revision+2});
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage)),before.saved);

  await page.evaluate(text=>testEditor.setDraft(text,'latex',{context:'test-document'}),formula);
  for (const [type,{name,suffix}] of Object.entries(types)) {
    await click(trigger);
    await find(format).selectOption(type);
    await accept();
    const approved = await find(content).inputValue();
    const request = await plan({});
    await double(submit);
    await closed();
    const state = await result(request);
    assert.deepEqual(state.steps,['save','first','create','ready','write','last','close','verify']);
    assert.equal(state.output,approved);
    assert.equal(state.options.suggestedName,'FormulaWeave-'+name+suffix);
    assert.deepEqual(state.options.types[0].accept,{'text/plain':[suffix]});
    assert.equal(await page.evaluate(()=>testEditor.getDraft().context),'test-document');
  }

  await click(trigger);
  await click(open);
  await plan({text:equation,name:'пример.tex'});
  await click(choose);
  await settled();
  await changeSecond(ui);
  for (const options of [{cancel:'save'},{name:'пример.tex'},{occupied:'first'}]) {
    const id = await plan(options);
    await click(submit);
    await settled();
    const state = await result(id);
    assert.equal(state.options.suggestedName,'FormulaWeave-copy.tex');
    assert.equal(state.steps[0],'save');
    assert.ok(!state.steps.includes('create'));
    assert.equal(state.output,undefined);
    await checkText(ui,corrected);
    assert.equal(await ui.source(),formula);
  }
  await click(cancel);
  await closed();
  assert.equal(await page.evaluate(()=>testEditor.getDraft().context),'test-document');

  await click(trigger);
  await find(format).selectOption('latex');
  for (const [options,pattern,last] of [
    [{cancel:'save'},/отменено/,'save'],
    [{name:'wrong.xml'},/расширением/,'first'],
    [{occupied:'first'},/новое имя/,'first'],
    [{occupied:'ready'},/новое имя/,'abort'],
    [{changed:'last'},/новое имя/,'abort'],
    [{occupied:'last'},/новое имя/,'abort'],
    [{fail:'create'},/не подтверждено/,'create'],
    [{cancel:'write'},/не подтверждено/,'abort'],
    [{fail:'close'},/не подтверждено/,'abort'],
    [{corrupt:true},/подтвердить содержимое/,'verify'],
  ]) {
    const id = await plan(options);
    await click(submit);
    await settled();
    const state = await result(id);
    assert.equal(state.steps.at(-1),last);
    if (!options.corrupt) assert.equal(state.output,undefined);
    assert.match(await find('.ff-feedback').textContent(),pattern);
    assert.doesNotMatch(await find(dialog).textContent(),/private-path|test-document/);
    await focused(ui,submit);
    assert.equal(await ui.source(),formula);
  }
  await page.evaluate(()=>{window.savePicker=window.showSaveFilePicker;window.showSaveFilePicker=undefined;});
  await click(submit);
  await find(error).filter({hasText:/браузере/}).waitFor();
  await page.evaluate(()=>{window.showSaveFilePicker=window.savePicker;});
  await click(open);
  for (const [options,pattern] of [[{cancel:'open'},/отменён/],[{fail:'get'},/доступ/],[{fail:'read'},/недоступен/]]) {
    await plan({...options,text:'x'});
    await click(choose);
    await settled();
    assert.match(await find('.ff-feedback').textContent(),pattern);
    assert.doesNotMatch(await find(dialog).textContent(),/private-path/);
    await focused(ui,choose);
    assert.ok(await find(submit).isDisabled());
  }
  await press('Escape');
  await closed();

  // Lose and regain the same panel while the first picker, handle or read
  // is outstanding. Neither a late success nor a late rejection owns B.
  for (const stage of ['open','get','read']) {
    await click(trigger);
    await click(open);
    const stale = await plan({hold:stage,fail:stage==='read'?'read':null,text:'old'});
    await click(choose);
    await wait(stale,stage);
    if (stage==='open') await press('Escape');
    if (stage==='get') await panels();
    await reopen();
    await click(open);
    const current = await plan({hold:'read',text:'k+7'});
    await click(choose);
    await wait(current,'read');
    await release(stale);
    assert.equal((await result(stale)).steps.at(-1),stage);
    assert.ok(await find(choose).isDisabled());
    await focused(ui,cancel);
    await release(current);
    await settled();
    assert.equal(await find(content).inputValue(),'k+7');
    assert.equal(await find(error).count(),0);
    await focused(ui,choose);
    await press('Escape');
    await closed();
  }

  await click(trigger);
  await click(open);
  const old = await plan({text:'a+4',hold:'read'});
  await click(choose);
  await wait(old,'read');
  await page.evaluate(()=>document.querySelector('#guide').click());
  await closed();
  await release(old);
  assert.equal(await find('dialog[open]').count(),1);
  assert.ok(await find('#dialog').evaluate(el=>el.contains(document.activeElement)));
  await press('Escape');
  assert.equal(await ui.source(),formula);

  for (const [stage,action] of [
    ['save','escape'],['first','panels'],['create','reopen'],['ready','context'],
    ['write','escape'],['last','update'],
  ]) {
    await page.evaluate(text=>testEditor.setDraft(text,'latex'),formula);
    await click(trigger);
    await find(format).selectOption('latex');
    const obsolete = await plan({hold:stage});
    await click(submit);
    await wait(obsolete,stage);
    if (action==='escape') await press('Escape');
    if (action==='panels') await panels();
    if (action==='context') {
      assert.ok(await page.evaluate(()=>testEditor.bindDraftContext(testEditor.getDraft().revision,'new-association')));
    }
    if (action==='update') await page.evaluate(()=>testEditor.setDraft('u+3','latex'));
    if (action!=='context') {
      await reopen();
      await focused(ui,format);
    }
    await release(obsolete);
    const state = await result(obsolete);
    assert.equal(state.output,undefined);
    assert.equal(state.steps.at(-1),['save','first'].includes(stage)?stage:'abort');
    if (action==='context') {
      await closed();
      assert.equal(await page.evaluate(()=>testEditor.getDraft().context),'new-association');
    } else {
      await focused(ui,format);
      assert.equal(await find(error).count(),0);
      assert.equal(await ui.source(),action==='update'?'u+3':formula);
      await click(cancel);
    }
  }

  for (const phase of ['picker','preview']) {
    await page.evaluate(()=>testEditor.setDraft('prior','latex'));
    await click(trigger);
    await click(open);
    const id = await plan({text:'replacement',hold:phase==='picker'?'open':null});
    await click(choose);
    if (phase==='picker') await wait(id,'open');
    else await settled();
    assert.ok(await page.evaluate(()=>testEditor.bindDraftContext(testEditor.getDraft().revision,'now-linked')));
    if (phase==='picker') {
      await release(id);
      assert.deepEqual((await result(id)).steps,['open']);
    } else await click(submit);
    await closed();
    assert.equal(await ui.source(),'prior');
    assert.equal(await page.evaluate(()=>testEditor.getDraft().context),'now-linked');
  }
  await page.evaluate(()=>testEditor.setDraft('⨋x','latex'));
  await click(trigger);
  await find(format).selectOption('latex');
  assert.ok(await find(submit).isDisabled());
  assert.match(await find(error).textContent(),/Выберите другой формат.*mathop/);
  await click('.ff-output summary');
  assert.equal(await find('.ff-output details textarea').inputValue(),'⨋x');
  await find(format).selectOption('mathml');
  await accept();
  assert.ok(await find(submit).isEnabled());
  await page.evaluate(()=>{
    document.querySelector('.ff-dialog').close();
    document.querySelector('.ff-trigger').click();
  });
  await focused(ui,format);
  await click(cancel);
  await page.evaluate(()=>testEditor.setDraft('x+3','latex'));
  await click(trigger);
  await find(format).selectOption('latex');
  const final = await plan({hold:'close'});
  await double(submit);
  await wait(final,'close');
  assert.ok(await find(submit).isDisabled());
  assert.ok(await find(cancel).isDisabled());
  await press('Escape');
  assert.equal(await find(dialog).count(),1);
  await release(final);
  await closed();
  assert.equal((await result(final)).output,'x+3');
  assert.deepEqual(await page.evaluate(()=>navigator.clipboard.writes),[]);
}

await freshProfile(profile=>run(profile,host,{virtual:true,init:setupPicker}));
console.log('Модель файлового диалога: привязки, повторы, задержки, отказы и проверка нового файла — успешно.');

await freshProfile(async profile => {
  const box = '.ff-project', check = '.ff-preview-macros', math = '.ff-dialog .fw-preview math';
  const visible = text => text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  const projects = ['x','y'].map((value,index)=>({
    value, digit:String(index+3),
    text:'\uFEFF\\newcommand{\\R}{'+value+'}\r\n\\begin{equation}\n\\R^n\\to\\R\r\n\\end{equation}\n',
  }));
  async function start({click,find}) {
    await click(trigger);
    await click('.ff-macros');
    assert.equal(await find(box).inputValue(),'');
  }
  async function verify({click,find}, expected) {
    assert.equal(await find(math).count(),0);
    await click(check);
    await find(math+' msup').waitFor();
    assert.equal((await find(math).textContent()).replace(/\s/g,''),expected);
  }
  async function reject({find,click}, text, reason) {
    await find(box).fill(text);
    assert.ok(await find(submit).isDisabled());
    await click(check);
    assert.match(await find('.ff-feedback').innerText(),reason);
    assert.ok(await find(box).isEditable());
    assert.equal(await find(box).inputValue(),text);
    assert.equal(await find(math).count(),0);
    assert.ok(await find(submit).isDisabled());
  }
  await run(profile,async ui => {
    const {find,click,page} = ui;
    const draft = await ui.source();
    for (const p of projects) {
      await start(ui);
      await upload(ui,p.value+'.tex',p.text);
      assert.equal(await find(box).inputValue(),visible(p.text));
      await verify(ui,p.value+'n→'+p.value);
      await find(box).fill(visible(p.text).replace('^n','^'+p.digit));
      assert.ok(await find(submit).isDisabled());
      await verify(ui,p.value+p.digit+'→'+p.value);
      assert.equal(await find(submit).innerText(),'Сохранить копию .tex');
      const pending = page.waitForEvent('download');
      await click(submit);
      const copy = await pending;
      p.bytes = await readFile(await copy.path());
      assert.deepEqual(p.bytes,Buffer.from(p.text.replace('^n','^'+p.digit)));
      assert.equal(await ui.source(),draft);
    }
  });
  await run(profile,async ui => {
    const {find,click} = ui;
    const mixed = '\\newcommand{\\R}{x}\r\n% keep\n\\R^n\\to\\R';
    await start(ui);
    await upload(ui,'mixed.tex',mixed);
    await find(box).fill('% new\n'+visible(mixed));
    await find(box).fill('% new\n'+visible(mixed).replace('^n','^3'));
    await verify(ui,'x3→x');
    const saveCopy = ui.page.waitForEvent('download');
    await click(submit);
    const changed = await readFile(await (await saveCopy).path(),'utf8');
    assert.equal(changed,'% new\r\n'+mixed.replace('^n','^3'));
    for (const [mode,expected] of [['undo',mixed],['delete',mixed.replace('\r\n% keep','')]]) {
      await start(ui);
      await upload(ui,'line.tex',mixed);
      await find(box).evaluate((area,mode)=>{
        area.focus();
        const pos=area.value.indexOf('% keep');
        area.setSelectionRange(mode==='undo' ? pos : pos-1,mode==='undo' ? pos+7 : pos+6);
      },mode);
      await ui.press('Delete');
      if (mode==='undo') await ui.press('Control+z');
      await verify(ui,'xn→x');
      const pending=ui.page.waitForEvent('download');
      await click(submit);
      assert.equal(await readFile(await (await pending).path(),'utf8'),expected);
    }
    const collision = '\\newcommand{\\R}{x}\n% keep\r% keep\n\\R^n\\to\\R';
    await start(ui);
    await upload(ui,'collision.tex',collision);
    await find(box).evaluate(area=>{
      area.focus();
      const pos=area.value.lastIndexOf('% keep');
      area.setSelectionRange(pos,pos+6);
    });
    await ui.press('Delete');
    assert.match(await find('.ff-feedback').innerText(),/переноса строки/);
    await click(check);
    assert.ok(await find(submit).isDisabled());
    await find(box).focus();
    await ui.press('Control+z');
    await verify(ui,'xn→x');
    await click(cancel);
    const sq = '\\newcommand{\\sq}[1]{#1^2}\n';
    await start(ui);
    await reject(ui,sq+'\\R',/неизвестный макрос.*\\R/i);
    await find(box).fill(sq+'\\sq{z}');
    await verify(ui,'z2');
    await reject(ui,'\\newcommand{\\R}{\\R}\n\\R',/рекурс/i);
    await reject(ui,sq+'\\input{other}',/запрещ|недопустим/i);
    await reject(ui,sq+'\\href{https://example.invalid}{z}',/запрещ|недопустим/i);
    await reject(ui,sq+'z'.repeat(16385),/предел|размер/i);
    await click(cancel);
    for (const p of projects.toReversed()) {
      await start(ui);
      await upload(ui,'copy.tex',p.bytes);
      assert.equal(await find(box).inputValue(),visible(p.text.replace('^n','^'+p.digit)));
      await verify(ui,p.value+p.digit+'→'+p.value);
      await reject(ui,sq+'\\R',/неизвестный макрос.*\\R/i);
      await click(cancel);
    }
  });
});
console.log('Two macro projects, byte comparison and independent restart OK');

await freshProfile(profile=>run(profile,async ui=>{
  const {page,find,click} = ui;
  const tex = (name,data)=>({name,mimeType:'text/plain',buffer:Buffer.from(data)});
  const a = tex('a.tex','% \\frac{a}{x+1}\n\\begin{equation}\\frac{a}{x+1}\\end{equation}');
  const text = '\uFEFF% 𝑥 глава А\r\n\\begin{equation}\n\\frac{b}{x + 1}+\\frac{b}{x + 1}\\label{b}\r\n\\end{equation}\n\\ref{b}\r\n';
  const b = join(profile,'b.tex'), other = join(profile,'a.tex'), blocked = join(profile,'outside.tex');
  const outside = tex('outside.tex','\\input{other}');
  await Promise.all([writeFile(b,text),writeFile(other,a.buffer),writeFile(blocked,outside.buffer)]);
  const downloads = [];
  page.on('download',d=>downloads.push(d));
  await ui.set(formula);
  async function search(files,query) {
    await click(trigger);
    await click('.ff-search');
    assert.equal(await find('.ff-hit').count(),0);
    assert.ok(await find('.ff-search-files').evaluate(el=>el.multiple && !el.files.length));
    await find('.ff-search-files').setInputFiles(files);
    await find('.ff-query').fill(query);
    await click('.ff-find');
    await find('.ff-hit').first().waitFor();
  }
  await search([other,b,blocked],'x+1');
  assert.deepEqual(await find('.ff-hit mark').allTextContents(),['x+1','x + 1','x + 1']);
  await click('.ff-skips summary');
  const skips = await find('.ff-skips').innerText();
  assert.match(skips,/outside\.tex/);
  const last = find('.ff-hit').last();
  for (const re of [/b\.tex/,/equation/,/3/]) assert.match(await last.innerText(),re);
  await last.click();
  const [ro,src,start,end] = await find('.ff-location').evaluate(el=>[el.readOnly,el.value,el.selectionStart,el.selectionEnd]);
  assert.ok(ro);
  assert.equal(src.replace(/^\uFEFF/,''),text.slice(1).replaceAll('\r\n','\n'));
  assert.equal(start,src.lastIndexOf('x + 1'));
  assert.equal(src.slice(start,end),'x + 1');
  await click('.ff-back');
  assert.equal(await find('.ff-skips').innerText(),skips);
  await last.click();
  await find('.ff-replacement').fill('y+1');
  const consent = find('.ff-confirm'), verify = find('.ff-verify');
  assert.ok(await verify.isDisabled());
  await consent.check();
  assert.ok(await verify.evaluate(el=>!el.multiple && !el.disabled));
  await writeFile(b,text.replace('А','Б'));
  await verify.setInputFiles(b);
  await find(error).waitFor();
  assert.equal(downloads.length,0);
  assert.ok(!await consent.isChecked());
  assert.ok(await verify.isDisabled());
  assert.equal(await verify.evaluate(el=>el.files.length),0);
  await consent.check();
  await writeFile(b,text);
  const pending = page.waitForEvent('download');
  await verify.setInputFiles(b);
  const copy = await pending, bytes = await readFile(await copy.path());
  assert.equal(copy.suggestedFilename(),'FormulaWeave-copy.tex');
  assert.deepEqual(bytes,Buffer.from(text.replace('x + 1}\\label','y+1}\\label')));
  assert.deepEqual(await readFile(other),a.buffer);
  assert.deepEqual(await readFile(blocked),outside.buffer);
  assert.deepEqual(await readFile(b),Buffer.from(text));
  await search([a,tex(copy.suggestedFilename(),bytes),outside],'y+1');
  await click('.ff-skips summary');
  assert.equal(await find('.ff-hit mark').innerText(),'y+1');
  assert.equal(await find('.ff-skips').innerText(),skips.replace('b.tex ·',copy.suggestedFilename()+' ·'));
  await click('.ff-hit');
  await find('.ff-replacement').fill('z');
  await consent.check();
  await click(cancel);
  await focused(ui,trigger);
  assert.equal(await ui.source(),formula);
  assert.equal(downloads.length,1);
}));
console.log('Two chapters, exact range, stale file refusal and single-copy download OK');
