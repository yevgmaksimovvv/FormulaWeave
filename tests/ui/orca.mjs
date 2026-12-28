// Run only on an ephemeral GitHub-hosted Linux VM under a fresh Xvfb display.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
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
    if((await log()).slice(offset).split('\n').some(line=>/Принадлежит/.test(line) && /speech|speak/i.test(line))) break;
    await pause(500);
  }
  const complete=await log();
  if (!complete.includes('Принадлежит')) {
    const onlyEvent = line => line.replace(/^.*? - /,'').replace(/[^a-zA-Z _():-].*$/,'').slice(0,68);
    console.log('Last reader events',complete.split('\n').slice(-14).map(onlyEvent));
    console.log('Event counts', ['EVENT MANAGER','SPEECH','ACTION','browser','traceback','timeout','Exception','target','FormulaWeave','Редактор','фокус'].map(k=>[k,complete.split(k).length-1]));
  }
  const trace=complete.slice(offset);
  console.log('Full trace',complete.length,'bytes, browser references',complete.split(/chrom(e|ium)/i).length-1,'palette actions',complete.split('Принадлежит').length-1);
  // Report only counts and fixed synthetic strings, never session logs.
  const output=await readFile(env.RUNNER_TEMP+'/orca-output','utf8').catch(()=>'');
  console.log('Reader diagnostics',output.length,'bytes, errors',output.split(/error|exception|traceback/i).length-1,'palette events',output.split('Принадлежит').length-1);
  const relevant=trace.split('\n').filter(line=>line.includes('Принадлежит'));
  const spoken=relevant.filter(line=>/speak|speech|voice|utterance|present/i.test(line));
  console.log('Orca events after opening the palette',trace.length,'characters, matched option',relevant.length,'presentation',spoken.length);
  console.log('Event types',Object.fromEntries(['focus','active-descendant','selection-changed','speech','combobox'].map(k=>[k,trace.toLowerCase().split(k).length-1])));
  assert.deepEqual(errors,[]);
  assert.ok(relevant.length,'No Orca option in the virtual accessibility session');
  assert.ok(spoken.length,'Orca did not report presenting the selected option');
  console.log('Orca and Chromium at 320 px: Принадлежит, denominator insertion and removal OK');
} finally { await browser.close(); }
