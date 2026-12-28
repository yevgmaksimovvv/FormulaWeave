// Run only on an ephemeral GitHub-hosted Linux VM under a fresh Xvfb display.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {resolve,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {parseFormula} from '../../src/core/index.js';

const env=process.env;
assert.equal(env.RUNNER_ENVIRONMENT,'github-hosted');
assert.equal(env.RUNNER_OS,'Linux');
assert.equal(env.GITHUB_ACTIONS,'true');
assert.ok(env.DISPLAY && env.FW_READER_LOG && env.DBUS_SESSION_BUS_ADDRESS);
const dist=resolve('dist')+sep;
const browser=await chromium.launch({headless:false,args:[
  '--disable-background-networking','--disable-sync','--disable-component-update',
  '--force-renderer-accessibility=complete','--mute-audio','--host-resolver-rules=MAP * ~NOTFOUND',
]});
try {
  const page=await browser.newPage({offline:true,serviceWorkers:'block',permissions:[],
    viewport:{width:320,height:680},locale:'ru-RU'});
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:undefined});
    for(const name of ['copy','cut','paste']) addEventListener(name,e=>{
      e.preventDefault();e.stopImmediatePropagation();
    },true);
  });
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.protocol==='file:' && fileURLToPath(url).startsWith(dist)) return route.continue();
    errors.push('Unexpected request');
    return route.abort();
  });
  await page.goto(pathToFileURL(dist+'index.html').href);
  await page.locator('#editor').waitFor();
  await page.evaluate(()=>document.fonts.ready);
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const keys=async(...values)=>{for(const key of values) await page.keyboard.press(key,{delay:40});};
  await pause(1200);
  await keys('Alt+3','Tab','Enter','x','Tab','y','2','ArrowLeft');
  const formula=()=>page.locator('#editor').evaluate(el=>el.value);
  const first=await formula();
  assert.equal(first,'\\frac{x}{y2}');
  const log=()=>readFile(env.FW_READER_LOG,'utf8').catch(()=>'');
  await page.bringToFront();
  // CDP input alone does not establish a window's active status for AT-SPI.
  // Limit X11 actions to this exact title on the isolated Xvfb server.
  assert.match(env.DISPLAY,/^:\d+(?:\.0)?$/);
  const x = (...args)=>execFileSync('xdotool',args,{encoding:'utf8',timeout:8000}).trim();
  const owned=x('search','--onlyvisible','--name','FormulaWeave').split('\n');
  assert.equal(owned.length,1);
  assert.match(owned[0],/^\d+$/);
  const activate=async()=>{
    x('windowactivate','--sync',owned[0]);
    assert.equal(x('getactivewindow'),owned[0]);
    await page.waitForFunction(()=>document.hasFocus() && document.visibilityState==='visible');
  };
  await activate();
  await pause(5000);
  const offset=(await log()).length;
  console.log('Orca startup trace size',offset);
  await keys('Alt+5');
  await page.locator('#paletteQuery').waitFor();
  await page.keyboard.type('in',{delay:120});
  await pause(950);
  await keys('ArrowDown','ArrowUp');
  await pause(2800);
  await keys('Enter');
  assert.deepEqual(parseFormula(await formula(),'mathlive').tree,parseFormula('\\frac{x}{y\\in 2}','latex').tree);
  await keys('Backspace');
  assert.equal(await formula(),first);
  await pause(800);
  for(let n=0;n<40;n++) {
    if((await log()).slice(offset).split('\n').some(line=>/Принадлежит/.test(line) && /SPEECH DISPATCHER: Speaking/i.test(line))) break;
    await pause(500);
  }
  const trace=(await log()).slice(offset);
  // Report only counts and fixed synthetic strings, never session logs.
  const relevant=trace.split('\n').filter(line=>line.includes('Принадлежит'));
  const spoken=relevant.filter(line=>/SPEECH DISPATCHER: Speaking/i.test(line));
  console.log('Orca events after opening the palette',trace.length,'characters, matched option',relevant.length,'speech dispatches',spoken.length);
  console.log('Event types',Object.fromEntries(['focus','active-descendant','selection-changed','speech','combobox'].map(k=>[k,trace.toLowerCase().split(k).length-1])));
  // Ask the reader for the structure before any edit. Check the actual
  // text sent for speech separately from Chromium's accessibility tree.
  const beforeStructure=(await log()).length;
  await keys('Alt+4');
  await page.locator('#structureDescription').waitFor();
  assert.match(await page.locator('#structureDescription').textContent(),/Числитель.*Знаменатель/u);
  let presented='';
  for(let tries=0; tries<36; tries++) {
    presented=(await log()).slice(beforeStructure).split('\n')
      .filter(line=>/SPEECH DISPATCHER: Speaking/i.test(line)).join(' ');
    if (/Числитель.*Знаменатель/iu.test(presented)) break;
    await pause(500);
  }
  assert.ok(/Числитель.*Знаменатель/iu.test(presented),'Orca did not present numerator before denominator');
  await keys('Escape');
  await page.locator('#dialog').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>document.activeElement.id),'editor');
  await keys('ArrowRight','Shift+ArrowLeft','7');
  assert.equal(await formula(),'\\frac{x}{y7}');
  await keys('Control+z');
  assert.equal(await formula(),first);
  await keys('Control+y');
  assert.equal(await formula(),'\\frac{x}{y7}');
  await keys('Shift+ArrowLeft','8');
  assert.equal(await formula(),'\\frac{x}{y8}');
  console.log('Orca structure speech order, keyboard focus, replacement, undo, redo and second edit OK');
  let automatic=0;
  for (let attempt=0;attempt<3;attempt++) {
    // Each attempt begins after the previous live message has cleared.
    await page.waitForFunction(()=>!document.querySelector('#editorAlert').textContent);
    await pause(2300);
    await activate();
    x('key','--delay','80','alt+2');
    if(attempt!==0) await pause(500);
    x('key','--delay','80','alt+1');
    if(attempt!==0) await pause(850);
    const beforeWarning=(await log()).length;
    assert.equal(x('getactivewindow'),owned[0]);
    x('key','--delay','80',...(attempt===0 ? ['BackSpace','BackSpace'] : ['BackSpace']));
    const warning=page.locator('#warning[role=alert]');
    await warning.filter({hasText:'Заполните знаменатель дроби'}).waitFor({timeout:5000});
    assert.ok(await page.locator('#copy').isDisabled());
    let announced=false;
    for(let tries=0; tries<30; tries++) {
      // Only count text actually passed to Speech Dispatcher. It can split
      // an utterance into adjacent runs or surround words with SSML marks.
      const speech=(await log()).slice(beforeWarning).split('\n')
        .map(line=>line.match(/SPEECH DISPATCHER: Speaking '(.*)' as (?:string|ssml)/i)?.[1])
        .filter(Boolean).map(s=>s.replace(/<[^>]*>/g,' ')).join(' ');
      announced=/Заполните\s+знаменатель\s+дроби/iu.test(speech);
      if(announced) break;
      await pause(500);
    }
    if(!announced) {
      const excerpt=(await log()).slice(beforeWarning).split('\n');
      const vocabulary=/заполните|знаменатель|дроби|предупреждение|alert|доступно|конец|позиция|сохранено|ошибка|фокус|начало|пусто/giu;
      const events=excerpt.filter(line=>/Заполните|SPEECH DISPATCHER: Speaking/iu.test(line));
      console.log('Synthetic warning trace',events.slice(-80).map(line=>{
        const type=line.includes('SPEECH DISPATCHER: Speaking')?'dispatch':
          (line.match(/ - ([A-Z ]{2,24}):/)?.[1]??'event');
        return [type,...(line.match(vocabulary)??[])];
      }).filter(parts=>parts.length>1));
      console.log('Reader live event decisions',excerpt.filter(l=>/live region|liveregion|alert:|redundant|interrupt|queue.*message/i.test(l))
        .slice(-32).map(l=>l.replace(/^.*? - /,'').replace(/[^a-zA-Z _():-].*$/,'').slice(0,104)));
      console.log('Alert event counts',excerpt.filter(l=>/Заполните/i.test(l)).length,
        excerpt.filter(l=>/SPEECH DISPATCHER: Speaking/i.test(l)).length,
        await page.locator('#editorAlert').textContent());
    }
    if (announced) automatic++;
    console.log('Automatic alert after input switch',attempt+1,announced);
    const requested=(await log()).length;
    await keys('Alt+4');
    await page.locator('#structureDescription').waitFor();
    assert.match(await page.locator('#structureDescription').textContent(),/Заполните знаменатель дроби/iu);
    let readOnRequest=false;
    for(let i=0;i<30;i++) {
      const speech=(await log()).slice(requested).split('\n')
        .map(line=>line.match(/SPEECH DISPATCHER: Speaking '(.*)' as (?:string|ssml)/i)?.[1])
        .filter(Boolean).map(s=>s.replace(/<[^>]*>/g,' ')).join(' ');
      if (/Заполните\s+знаменатель\s+дроби/iu.test(speech)) { readOnRequest=true; break; }
      await pause(500);
    }
    assert.ok(readOnRequest,'Orca missed the explicit error description');
    await keys('Escape');
    await page.locator('#dialog').waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>document.activeElement.id),'editor');
    const digit=String(4+attempt);
    await keys(digit);
    assert.equal(await formula(),'\\frac{x}{'+digit+'}');
    assert.ok(await warning.isHidden());
    assert.equal(await page.evaluate(()=>document.activeElement.id),'editor');
    console.log('Orca read the missing denominator warning on request OK',attempt+1);
  }
  assert.equal(automatic,3,'Automatic speech dispatch count');

  // Listen for the specific reason, separately from the visible comparison.
  await activate();
  await page.locator('#target').selectOption('docs');
  await page.locator('#format').selectOption('latex');
  await activate();
  x('key','--delay','80','alt+2');
  await page.waitForFunction(()=>document.activeElement?.id==='source');
  await page.locator('#source').fill('\\sum_{j=2}^6 ');
  await pause(2200);
  const lossStart=(await log()).length;
  assert.equal(x('getactivewindow'),owned[0]);
  x('key','--delay','80','x');
  const announcement=page.locator('#editorAlert');
  const cause=/слагаемое\s+может\s+оказаться\s+вне\s+суммы/iu;
  await page.locator('#lossReview').filter({hasText:cause}).waitFor({timeout:5000});
  await announcement.filter({hasText:cause}).waitFor({state:'attached',timeout:5000});
  assert.match(await announcement.textContent(),cause);
  let lossSpoken=false;
  for(let i=0;i<30;i++) {
    const speech=(await log()).slice(lossStart).split('\n')
      .map(line=>line.match(/SPEECH DISPATCHER: Speaking '(.*)' as (?:string|ssml)/i)?.[1])
      .filter(Boolean).map(s=>s.replace(/<[^>]*>/g,' ')).join(' ');
    if(cause.test(speech)) {lossSpoken=true;break;}
    await pause(500);
  }
  if(!lossSpoken) {
    const lines=(await log()).slice(lossStart).split('\n').filter(l=>/SPEECH DISPATCHER: Speaking/i.test(l));
    console.log('Sum dispatch count and Russian words',lines.length,lines.slice(-15).map(l=>
      (l.match(/[а-яё]+/giu)??[]).slice(0,35)));
    console.log('Live region decisions',(await log()).slice(lossStart).split('\n')
      .filter(l=>/live region|liveregion|alert:|redundant|interrupt|queue.*message/i.test(l))
      .slice(-16).map(l=>l.replace(/^.*? - /,'').replace(/[^a-zA-Z _():-].*$/,'').slice(0,110)));
  }
  assert.ok(lossSpoken,'Orca missed the risk to the summand');
  await keys('Alt+4');
  await page.locator('#structureDescription').waitFor();
  assert.match(await page.locator('#structureDescription').textContent(),cause);
  await keys('Escape');
  await page.locator('#dialog').waitFor({state:'hidden'});
  await page.locator('#source').fill('\\frac{x}{7}');
  await page.locator('#lossReview').waitFor({state:'hidden',timeout:5000});
  assert.equal(await announcement.textContent(),'');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'source');
  console.log('Orca delivered the risk to the summand and the live region cleared on the fraction');
  assert.deepEqual(errors,[]);
  assert.ok(relevant.length,'No Orca option in the virtual accessibility session');
  assert.ok(spoken.length,'Orca did not report presenting the selected option');
  console.log('Orca and Chromium at 320 px: Принадлежит, denominator insertion and removal OK');
} finally { await browser.close(); }
