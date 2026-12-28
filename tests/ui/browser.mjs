import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { latexAssist } from './latex-assist.mjs';
import { paletteSearch } from './palette-search.mjs';
import { workspace } from './workspace.mjs';
import { firstFraction } from './first.mjs';
import { extensions, palette } from './additional.mjs';
import { wideMatrices } from './wide-matrices.mjs';
import { semantics } from './semantics.mjs';
import { textMode } from './text-mode.mjs';
import { textRoundtrip } from './text-roundtrip.mjs';
import { textPositions } from './text-positions.mjs';
import { reviewLosses } from './loss-review.mjs';
import { copyAdvice } from './copy-advice.mjs';
import { sessions } from './session.mjs';
import { referencePanel } from './panel.mjs';
import { transformations } from './transformations.mjs';
import { reorder } from './reorder.mjs';
import { units } from './units.mjs';
import { notation } from './notation.mjs';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import { DOCS_MIME } from '../../src/clipboard/index.js';
import { fraction as docsFraction, sum, integral, sine, logarithm } from '../clipboard/samples.js';

const evidence=process.env.FORMULAWEAVE_EVIDENCE;
const dist=resolve('dist');
const report={runs:[],accessibility:[]};
const latex=String.raw`\frac{\sqrt{x+1}}{y-2}`;
const tree=parseFormula(latex).tree;
const xml=serializeFormula(tree,'mathml').text;
const inWord=xml.replace('display="block"','display="inline"');
const inDocs=`\\(${latex}\\)`;
const host='https://formulaweave.invalid';
const axe=fileURLToPath(import.meta.resolve('axe-core/axe.min.js'));

function installClipboardMock() {
  // Even if the application's key binding fails, no native clipboard event
  // is allowed to read or write the host clipboard during these tests.
  for(const name of ['copy','cut','paste']) window.addEventListener(name,event=>{
    if(event.isTrusted) {
      if(name==='copy' && event.target.id==='source') {
        const input=event.target;
        window.copiedSelection=input.value.slice(input.selectionStart,input.selectionEnd);
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  },true);
  const mock={writes:[],deny:false,async write(items) {
    if(this.deny) throw new DOMException('Denied','NotAllowedError');
    const data=[];
    for(const item of items) {
      const formats={};
      for(const type of item.types) formats[type]=await (await item.getType(type)).text();
      data.push(formats);
    }
    this.writes.push(data);
  },async writeText(text) {
    if(this.deny) throw new DOMException('Denied','NotAllowedError');
    this.writes.push(text);
  }};
  Object.defineProperty(navigator,'clipboard',{value:mock});
}
async function inspectAccessibility(page,mode) {
  const values=await page.evaluate(async()=>{
    // The stylesheets are already loaded. axe must not re-fetch them via XHR
    // because the offline application intentionally forbids connect-src.
    const result=await axe.run(document,{preload:false,runOnly:{type:'tag',values:[
      'wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice',
    ]}});
    return {
      violations:result.violations.map(v=>[v.id,v.nodes.map(n=>[n.target,n.failureSummary])]),
      incomplete:result.incomplete.map(v=>v.id),
      passed:result.passes.length,
    };
  });
  report.accessibility.push({mode,...values});
  assert.deepEqual(values.violations,[],mode+' accessibility violations');
}
async function browserPage(browser,width,height,dpr,virtual=false,fixture=null,label='',folder=dist) {
  const ctx=await browser.newContext({
    viewport:{width,height},deviceScaleFactor:dpr,locale:'ru-RU',serviceWorkers:'block',
    offline:true,permissions:[],
  });
  const errors=[];
  const files=new Set();
  await ctx.addInitScript(installClipboardMock);
  await ctx.addInitScript({path:axe});
  await ctx.route('**/*',async route=>{
    const url=new URL(route.request().url());
    const local=virtual ? url.origin===host : url.protocol==='file:';
    const path=local && (virtual?resolve(folder,decodeURIComponent(url.pathname.slice(1))):fileURLToPath(url));
    if(!path || !path.startsWith(folder+sep)) {
      errors.push('Неожиданный запрос '+url.href);
      return route.abort();
    }
    const name=path.slice(folder.length+1);
    files.add(name);
    if(virtual && fixture && name==='app.js') return route.fulfill({contentType:'text/javascript',body:fixture});
    if(virtual) return route.fulfill({path});
    return route.continue();
  });
  const page=await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror',error=>errors.push(String(error)));
  page.on('requestfailed',request=>errors.push(request.url()+' '+request.failure()?.errorText));
  page.on('console',message=>{
    if(['warning','error'].includes(message.type())) errors.push(message.text());
  });
  await page.goto(virtual ? host+'/index.html' : pathToFileURL(resolve(folder,'index.html')).href);
  await page.waitForSelector('#editor');
  await page.evaluate(()=>document.fonts.ready);
  const id=selector=>page.locator('#'+selector);
  const click=name=>id(name).click();
  const button=label=>page.getByRole('button',{name:label,exact:true}).click();
  const press=async (...keys)=>{for(const key of keys) await page.keyboard.press(key);};
  const source=()=>id('source').inputValue();
  const value=()=>id('editor').evaluate(f=>f.value);
  const setTarget=target=>id('target').selectOption(target);
  const fill=text=>id('source').fill(text);
  const writes=()=>page.evaluate(()=>navigator.clipboard.writes);
  const focused=()=>page.evaluate(()=>document.activeElement.id);
  const mode=(label || (fixture?'extensions':virtual?'host':'file'))+'-'+width+'x'+height+'-'+dpr;
  const shot=async (label,fullPage=true)=>{
    if(!evidence) return;
    await page.mouse.move(1,1);
    await page.evaluate(()=>document.fonts.ready);
    await page.screenshot({path:resolve(evidence,mode+'-'+label+'.png'),fullPage});
  };
  const paste=(data,intoSource=false)=>page.evaluate(({data,intoSource})=>{
    const target=intoSource?document.querySelector('#source'):
      document.querySelector('#editor').shadowRoot.querySelector('[part="keyboard-sink"]');
    const clipboardData=new DataTransfer();
    for(const [type,content] of Object.entries(data)) clipboardData.setData(type,content);
    return target.dispatchEvent(new ClipboardEvent('paste',{cancelable:true,bubbles:true,composed:true,clipboardData}));
  },{data,intoSource});
  const observe=async type=>page.evaluate(type=>{
    const target=type==='source'?document.querySelector('#source'):
      document.querySelector('#editor').shadowRoot.querySelector('[part="keyboard-sink"]');
    const clipboardData=new DataTransfer();
    const pass=target.dispatchEvent(new ClipboardEvent('copy',{cancelable:true,bubbles:true,composed:true,clipboardData}));
    return {pass,types:[...clipboardData.types],text:clipboardData.getData('text/plain'),html:clipboardData.getData('text/html')};
  },type);
  const finish=async()=>{
    assert.deepEqual(errors,[],mode+' browser errors');
    assert.ok(files.has('golos-cyrillic.woff2') && files.has('golos-latin.woff2'),mode);
    assert.ok(![...files].some(path=>/\.(wav|mp3|ogg)$/i.test(path)));
    report.runs.push({mode,files:[...files].sort(),errors});
    console.log(mode,'OK');
    await ctx.close();
  };
  return {page,id,click,button,press,source,value,fill,writes,setTarget,focused,shot,paste,observe,finish,mode};
}

async function docsClipboard(browser,virtual) {
  const {id,source,value,setTarget,observe,paste,finish,press,fill,click,focused,writes,shot} =
    await browserPage(browser,1120,760,1,virtual,null,virtual?'docs-host':'docs-file');
  const expected='\\frac{m}{4}';
  const selection={ [DOCS_MIME]:docsFraction, 'text/plain':'m4', 'text/html':'<img>' };
  await setTarget('docs');
  assert.equal(await paste(selection),false);
  assert.equal(await source(),expected);
  assert.equal(await value(),expected);
  await press('Alt+1','Control+a');
  const copied=await observe('field');
  assert.equal(copied.pass,false);
  assert.deepEqual(copied.types.sort(),['text/html','text/plain']);
  assert.equal(copied.text,'\\('+expected+'\\)');
  assert.deepEqual(parseFormula(copied.html,'mathml').tree,parseFormula(expected,'latex').tree);
  assert.ok(!await id('dialog').isVisible());
  await setTarget('word');
  const again=await observe('field');
  assert.deepEqual({...again,types:again.types.sort()},copied);
  await press('Alt+1','Control+a');
  assert.equal(await paste({...selection,[DOCS_MIME]:'invalid'}),false);
  assert.match(await id('notification').innerText(),/Google Документ/);
  assert.equal(await source(),expected);
  assert.ok(await paste(selection,true));
  assert.equal(await source(),expected);
  await click('clear');
  await setTarget('docs');
  await id('format').selectOption('latex');
  await fill('\\sum_{k=2}^m k^3');
  assert.match(await id('warning').innerText(),/суммы/);
  assert.equal(await id('warning').getAttribute('role'),'status');
  await press('Alt+1'); await id('copyAs').click();
  assert.equal(await focused(),'editor');
  assert.ok(await id('dialog').isHidden());
  assert.deepEqual(await writes(),['\\(\\sum_{k=2}^{m}k^{3}\\)']);
  assert.match(await id('notification').innerText(),/сверьте границы.+суммы/);
  await shot('sum');
  await setTarget('word');
  assert.ok(await id('warning').isHidden());
  for(const [sample,what] of [[sum,/суммы/],[integral,/подынтегрального/],
    [sine,/аргумента функции/],[logarithm,/аргумента функции/]]) {
    await click('clear');
    assert.equal(await paste({[DOCS_MIME]:sample,'text/plain':'fallback'}),false);
    assert.equal(await focused(),'editor');
    assert.ok(await id('dialog').isHidden());
    assert.ok(await id('copy').isEnabled());
    assert.match(await id('warning').innerText(),what);
    assert.notEqual(await source(),'fallback');
    assert.ok(await id('lossItems').locator('li[data-kind="detached"] mark').first().isVisible());
  }
  await shot('log');
  await finish();
}

async function warningOverflow(browser,virtual) {
  const {page,id,fill,press,focused,setTarget,shot,finish,mode}=await browserPage(
    browser,320,680,1,virtual,null,virtual?'warning-host':'warning-file');
  const message=id('warning');
  await setTarget('word');
  await id('format').selectOption('latex');
  await fill(String.raw`\sum_{\substack{i=1\\i\ne k}}^{n}a_i`);
  await press('Alt+1');
  await page.waitForFunction(()=>{
    const box=document.getElementById('warning');
    return box.clientHeight>0 && box.scrollHeight>box.clientHeight;
  });
  assert.equal(await message.getAttribute('role'),'alert');
  const waitForTab=enabled=>page.waitForFunction(enabled=>{
    const box=document.getElementById('warning');
    return enabled ? box.tabIndex===0 && box.scrollHeight>box.clientHeight && box.clientHeight>0 :
      !box.hasAttribute('tabindex') && box.scrollHeight<=box.clientHeight;
  },enabled);
  await waitForTab(true);
  await inspectAccessibility(page,mode+'-overflow');
  await press('Alt+2','Tab');
  assert.equal(await focused(),'warning');
  assert.match(await message.evaluate(box=>getComputedStyle(box).outline),/solid/);
  assert.equal(await message.evaluate(box=>box.scrollTop),0);
  await shot('focused');
  await press('End');
  await page.waitForFunction(()=>{
    const box=document.getElementById('warning');
    return box.scrollTop+box.clientHeight>=box.scrollHeight-1;
  });
  await press('Shift+Tab');
  assert.equal(await focused(),'source');
  await page.setViewportSize({width:1440,height:900});
  await waitForTab(false);
  await page.locator('#navigation [aria-controls="docx"]').click();
  await page.setViewportSize({width:320,height:680});
  await waitForTab(false);
  await page.locator('#navigation [aria-controls="editorPanel"]').click();
  await waitForTab(true);
  await press('Alt+2','Tab');
  assert.equal(await focused(),'warning');
  await press('End');
  await page.waitForFunction(()=>document.getElementById('warning').scrollTop>0);
  await fill(String.raw`\begin{matrix}1&2\\3&\end{matrix}`);
  await waitForTab(false);
  assert.match(await message.innerText(),/пустые ячейки/);
  assert.equal(await message.evaluate(box=>box.scrollTop),0);
  await fill('x+1');
  assert.ok(await message.isHidden());
  await waitForTab(false);
  await finish();
}

async function editing(browser,width,height,dpr,virtual) {
  const {page,id,click,button,press,source,value,fill,writes,setTarget,focused,shot,paste,observe,finish,mode}
    =await browserPage(browser,width,height,dpr,virtual);
  const audit=async state=>{
    if(!virtual && [1280,360].includes(width)) await inspectAccessibility(page,mode+'-'+state);
  };
  const blocked=async part=>{
    assert.ok(await id('copy').isDisabled());
    assert.match(await id('warning').innerText(),part);
  };
  const ready=async()=>{
    assert.ok(await id('copy').isEnabled(),await id('warning').innerText());
    assert.equal(await id('status').getAttribute('class'),'ready');
  };
  assert.equal(await focused(),'editor');
  assert.equal(await source(),'');
  assert.ok(await id('copy').isDisabled());
  await shot('empty');
  await audit('empty');
  await press('Alt+3','Tab');
  assert.equal(await page.evaluate(()=>document.activeElement.title),'Дробь');
  await press('Enter','Alt+3','Tab','ArrowRight','Enter');
  assert.equal(await focused(),'editor');
  assert.equal(await value(),'\\frac{\\sqrt{\\placeholder{}}}{\\placeholder{}}');
  assert.ok(await id('copy').isDisabled());
  assert.match(await id('status').innerText(),/2/);
  await shot('slots');
  await page.keyboard.type('x+1');
  await press('Tab');
  await page.keyboard.type('y-3');
  await press('Backspace','2');
  assert.equal(await value(),latex);
  assert.equal(await source(),latex);
  await ready();
  await shot('filled');
  await audit('filled');
  const cdp=await page.context().newCDPSession(page);
  const accessibility=await cdp.send('Accessibility.getFullAXTree');
  const description=accessibility.nodes.find(n=>n.role?.value==='textbox' && n.name?.value==='Формула')?.description?.value;
  assert.match(description,/Числитель.*Под корнем.*икс плюс 1.*Конец корня.*Знаменатель.*игрек минус 2/);
  await press('Alt+4');
  assert.equal(await page.locator('#dialog .readable').textContent(),description);
  await press('Escape','Alt+1','Shift+ArrowLeft','5');
  assert.equal(await value(),latex.replace('2','5'));
  await press('Control+z');
  assert.equal(await value(),latex);
  await press('Control+y');
  assert.equal(await value(),latex.replace('2','5'));
  await press('Backspace','Backspace','Backspace');
  await blocked(/знаменател/);
  await shot('blank');
  await press('Control+c');
  assert.deepEqual(await writes(),[]);
  await press('7');
  assert.equal(await value(),latex.replace('y-2','7'));
  await ready();
  await click('clear');
  await button('Дробь');
  await page.keyboard.type('x+1');
  await press('Shift+ArrowLeft','Shift+ArrowLeft','Shift+ArrowLeft');
  await button('Корень');
  await press('Tab');
  await page.keyboard.type('y-2');
  assert.equal(await value(),latex);
  assert.equal(await id('target').inputValue(),'word');
  await press('Control+c');
  async function common(n,text,expected) {
    await page.waitForFunction(count=>navigator.clipboard.writes.length>=count,n);
    const sent=await writes();
    assert.equal(sent.length,n);
    const data=sent.at(-1);
    assert.equal(data.length,1);
    assert.deepEqual(Object.keys(data[0]).sort(),['text/html','text/plain']);
    assert.equal(data[0]['text/plain'],text);
    assert.deepEqual(parseFormula(data[0]['text/html'],'mathml').tree,expected);
    return data;
  }
  const first=await common(1,inDocs,tree);
  const plainText=await page.evaluate(([formats])=>{
    const receiver=document.createElement('textarea');
    receiver.value='до  после';
    receiver.setRangeText(formats['text/plain'],3,3,'end');
    return receiver.value;
  },first);
  assert.equal(plainText,'до '+inDocs+' после');
  assert.ok(!await id('dialog').isVisible());
  await click('copyAs');
  assert.deepEqual(await writes(),[first,inWord]);
  await setTarget('docs');
  await click('copy');
  assert.deepEqual(await common(3,inDocs,tree),first);
  await click('copyAs');
  assert.deepEqual(await writes(),[first,inWord,first,inDocs]);
  await press('Alt+1','Shift+ArrowLeft','Control+c');
  await common(5,'\\(2\\)',parseFormula('2','latex').tree);
  await press('ArrowRight','Alt+2');
  assert.equal(await focused(),'source');
  assert.deepEqual(await observe('source'),{pass:true,types:[],text:'',html:''});
  const plainSelection=await id('source').evaluate(input=>{
    const start=input.value.indexOf('x');
    input.setSelectionRange(start,start+3);
    return input.value.slice(start,start+3);
  });
  assert.equal(plainSelection,'x+1');
  await press('Control+c');
  assert.equal(await page.evaluate(()=>window.copiedSelection),'x+1');
  assert.equal((await writes()).length,5);
  await press('ArrowRight');
  assert.ok(await paste({'text/plain':'ordinary text'},true));
  await page.evaluate(()=>{navigator.clipboard.deny=true;});
  await click('copy');
  await id('dialog').waitFor();
  assert.ok(!await id('notification').isVisible(),'Предыдущая копия не должна выглядеть как успешная новая операция');
  const selected=()=>page.locator('#dialog textarea').evaluate(t=>t.value.slice(t.selectionStart,t.selectionEnd));
  assert.equal(await selected(),inDocs);
  await shot('manual-copy');
  await press('Escape');
  await page.evaluate(()=>{navigator.clipboard.deny=false;});
  await click('clear');
  assert.equal(await paste({'text/plain':inDocs,'text/html':'<img src=x>'}),false);
  assert.deepEqual(parseFormula(await source()).tree,tree);
  assert.equal(await value(),latex);
  for(const bad of ['\\input{file}','\\includegraphics{image}','<img src=x>','<!DOCTYPE math><math/>','\\frac{a}{}']) {
    assert.equal(await paste({'text/plain':bad}),false);
    assert.equal(await value(),latex);
    assert.equal(await source(),inDocs);
  }
  await paste({'text/html':'<img src=x>'});
  assert.equal(await value(),latex);
  assert.equal(await page.locator('img,iframe,object').count(),0);
  await setTarget('word');
  for(const format of ['latex','ascii','unicodemath','mathml','omml']) {
    await id('format').selectOption(format);
    const expected=serializeFormula(tree,format).text;
    if(format==='latex') assert.equal(await source(),inDocs);
    else assert.equal(await source(),expected);
    assert.equal(await value(),latex);
    await setTarget(format);
    await click('copyAs');
    assert.equal((await writes()).at(-1),expected);
  }
  await setTarget('original');
  assert.notEqual(await source(),inDocs);
  await click('copyAs');
  assert.equal((await writes()).at(-1),inDocs);
  await click('original');
  assert.equal(await source(),inDocs);
  await setTarget('word');
  await fill('\\frac{a}{b}\\ne 0');
  await ready();
  await fill('\\frac{a}{}\\ne 0');
  await blocked(/знаменател/);
  await fill('\\frac{\\sqrt{}}{y-2}');
  await blocked(/корнем/);
  await fill('\\frac{}{y-2}');
  await blocked(/числител/);
  await audit('missing');
  await fill(latex);
  await press('Control+z');
  await blocked(/числител/);
  await press('Control+y');
  await ready();
  await fill('\\frac{x');
  await blocked(/закрыт|скобк|ожидал|аргумент/i);
  assert.equal(await value(),'');
  await fill(latex);
  await ready();
  await click('examples');
  await audit('examples');
  await button('Площадь круга');
  assert.match(await source(),/\\pi/);
  await press('Control+z');
  assert.equal(await source(),latex);
  await click('functions');
  await audit('functions');
  await click('symbols');
  await audit('symbols');
  await click('clear');
  await press('Alt+3');
  assert.equal(await focused(),'symbols');
  assert.match(await page.evaluate(()=>getComputedStyle(document.activeElement).outline),/solid/);
  await press('Alt+1','a');
  await button('Не равно');
  await press('b');
  await ready();
  assert.equal(await value(),'a\\ne b');
  await click('templates');
  await click('clear');
  await click('moreTemplates');
  await button('Матрица');
  await press('1','Tab','2','Tab','3','Tab','4','Backspace');
  assert.ok(await id('copy').isEnabled());
  assert.match(await id('warning').innerText(),/пустые ячейки/);
  await page.waitForFunction(()=>document.querySelector('#warning').getBoundingClientRect().bottom<=innerHeight+1);
  await shot('matrix-notice');
  await click('copyAs');
  assert.match(await id('dialogBody').innerText(),/пустые ячейки/);
  await press('Escape');
  await click('clear');
  await setTarget('docs');
  await fill('\\textcolor[HTML]{A32754}{q}');
  await id('format').selectOption('ascii');
  assert.equal(await source(),'q');
  assert.match(await id('warning').innerText(),/цвет/);
  const previous=(await writes()).length;
  await click('copyAs');
  assert.ok(await id('dialog').isVisible());
  assert.equal((await writes()).length,previous);
  await button('Скопировать');
  assert.match((await writes()).at(-1),/textcolor/);
  await fill('q+1');
  await click('restore');
  assert.equal(await source(),'\\textcolor[HTML]{A32754}{q}');
  await click('clear');
  await fill(latex);
  await id('zoomIn').focus();
  await press('Enter','Enter','Enter','Enter');
  assert.equal(await focused(),'zoomReset');
  assert.match(await id('zoomReset').getAttribute('aria-label'),/^200%/);
  await press('Alt+2','End','Backspace');
  await page.waitForFunction(()=>!document.querySelector('#warning').hidden && document.querySelector('#warning').getBoundingClientRect().bottom<=innerHeight+1);
  await shot('zoom-error');
  await click('zoomReset');
  await fill('x'+'+x'.repeat(65));
  await press('Alt+1','End');
  await page.waitForFunction(()=>document.querySelector('#field').classList.contains('more-left'));
  await press('Home');
  await page.waitForFunction(()=>document.querySelector('#field').classList.contains('more-right'));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===document.documentElement.clientWidth));
  assert.ok(await page.evaluate(()=>document.fonts.check('16px Golos','Запись') && document.fonts.check('italic 42px KaTeX_Math','x')));
  if(virtual) {
    await page.reload();
    assert.equal(await id('target').inputValue(),'docs');
    assert.equal(await source(),'');
  }
  await finish();
}
if(evidence) await mkdir(evidence,{recursive:true});
const browser=await chromium.launch({headless:true});
report.browser=browser.version();
try {
  await referencePanel(browser);
  await sessions(browser,browserPage);
  await textPositions(browser,browserPage);
  await textRoundtrip(browser,browserPage);
  for (const virtual of [false,true]) {
    const ui=await browserPage(browser,1170,860,1,virtual,null,virtual?'text-host':'text-file');
    await textMode(ui.page,ui.shot);
    await ui.finish();
  }
  await warningOverflow(browser,false);
  await warningOverflow(browser,true);
  await wideMatrices(browser,browserPage);
  await docsClipboard(browser,false);
  await docsClipboard(browser,true);
  await copyAdvice(browser,browserPage,inspectAccessibility);
  await reviewLosses(browser,browserPage,inspectAccessibility);
  await transformations(browser,browserPage);
  await reorder(browser,browserPage);
  await units(browser,browserPage);
  await notation(browser,browserPage);
  await semantics(browser,browserPage,320,640);
  await semantics(browser,browserPage,1440,900);
  report.latexAssist=await latexAssist(browser,browserPage);
  await workspace(browser,browserPage,inspectAccessibility);
  await firstFraction(browser,browserPage,inspectAccessibility);
  await paletteSearch(browser,browserPage,inspectAccessibility);
  await extensions(browser,browserPage);
  await palette(browser,browserPage);
  for(const size of [[360,710,1],[1280,720,1],[420,840,2],[320,640,1],[1440,920,1],[360,710,2,true]]) {
    await editing(browser,...size);
  }
} catch(error) {
  const page=browser.contexts().at(-1)?.pages().at(-1);
  if(evidence && page) await page.screenshot({path:resolve(evidence,'failure.png'),fullPage:true});
  if(page) console.error(await page.evaluate(()=>[document.activeElement?.id,
    document.getElementById('editor')?.value,document.getElementById('warning')?.innerText]));
  throw error;
} finally {
  if(evidence) await writeFile(resolve(evidence,'browser.json'),JSON.stringify(report,null,2)+'\n');
  await browser.close();
}
