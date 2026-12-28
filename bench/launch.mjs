import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { encodeLibrary } from '../src/library/catalog.js';
import { expressions, seed } from '../tests/library/profiles.mjs';
import { environment, stats } from './common.mjs';

assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.ok(process.argv[2]);
const roots={before:resolve(process.argv[2]),after:resolve('dist')};
const corrupt=expressions(200);
corrupt.at(-1).source='\\frac{x}{}';
const profiles={empty:null,large:await encodeLibrary(expressions(200,true)),damaged:await encodeLibrary(corrupt)};
const rounds=20;
const attempts=[];
const sameCode = (await readFile(join(roots.before,'app.js'))).equals(await readFile(join(roots.after,'app.js')));
console.log('Launch identical JavaScript', sameCode);

function observe() {
  Object.defineProperty(navigator,'clipboard',{value:{}});
  for (const event of ['copy','cut','paste']) window.addEventListener(event,e=>{
    e.preventDefault(); e.stopImmediatePropagation();
  },true);
  const m=window.timing={};
  const input=()=>document.querySelector('#editor');
  const focused=()=>document.activeElement===input() &&
    !!input()?.shadowRoot?.activeElement?.matches('[part~="keyboard-sink"]');
  const font=()=>[...document.fonts].find(f=>f.family.replace(/["']/g,'')==='KaTeX_Math'&&f.style==='italic'&&['normal','400'].includes(f.weight));
  function focus() {
    if(focused()) m.ready??=performance.now();
  }
  document.addEventListener('focusin',focus,true);
  document.addEventListener('DOMContentLoaded',()=>{
    m.dom=performance.now();
    focus();
    const status=document.querySelector('.fw-info p');
    const changed=()=>{
      if(/Хранится в этом профиле|Не удалось прочитать/.test(status.textContent)) m.library??=performance.now();
    };
    new MutationObserver(changed).observe(status,{childList:true,subtree:true,characterData:true});
    changed();
  },{once:true});
  document.addEventListener('keydown',e=>{
    if(e.key!=='x'||!e.isTrusted) return;
    focus();
    m.focus=focused();
    m.key=e.timeStamp;
    m.queue=performance.now()-e.timeStamp;
    m.fontAtKey=font()?.status??'missing';
    function frame() {
      const field=input();
      const content=field.shadowRoot?.querySelector('[part~="content"]');
      const atom=[...(content?.querySelectorAll('span')??[])].find(el=>
        el.textContent.trim()==='x' && el.getClientRects().length);
      if(!atom || font()?.status!=='loaded') {
        requestAnimationFrame(frame);
        return;
      }
      requestAnimationFrame(()=>{
        m.visible=performance.now();
        m.fontStart=performance.getEntriesByType('resource').find(e=>/KaTeX_Math-Italic\.woff2/.test(e.name))?.startTime;
      });
    }
    requestAnimationFrame(frame);
  },{capture:true});
}

async function pairMember(browser,build,profile,round) {
  const root=roots[build];
  const url=pathToFileURL(join(root,'index.html')).href;
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block',permissions:[],
    viewport:{width:1149,height:800},locale:'ru-RU'});
  const faults=[];
  try {
    await ctx.route('**/*',route=>{
      const target=new URL(route.request().url());
      if(target.protocol!=='file:' || !fileURLToPath(target).startsWith(root+sep)) {
        faults.push('unexpected request');return route.abort();
      }
      if(target.search==='?seed') return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Test</title>'});
      return route.continue();
    });
    if(profiles[profile]) {
      const setup=await ctx.newPage();
      await setup.goto(url+'?seed');
      assert.equal(await setup.title(),'Test');
      await seed(setup,profiles[profile]);
      await setup.close();
    }
    await ctx.addInitScript(observe);
    const page=await ctx.newPage();
    const network=await ctx.newCDPSession(page);
    let request;
    network.on('Network.requestWillBeSent',event=>{
      if(event.request.url.endsWith('/KaTeX_Math-Italic.woff2')) request=event.wallTime*1000;
    });
    await network.send('Network.enable');
    page.on('pageerror',()=>faults.push('page error'));
    for (const state of ['fresh','reload']) {
      const attempt={build,profile,round,state};
      attempts.push(attempt);
      request=undefined;
      if(state==='fresh') await page.goto(url,{waitUntil:'domcontentloaded'});
      else await page.reload({waitUntil:'domcontentloaded'});
      await page.keyboard.type('x+1');
      try {
        await page.waitForFunction(()=>window.timing.visible && window.timing.library,null,{timeout:5000});
      } catch {
        console.log('Missing signal',attempt,await page.evaluate(()=>({
          ...window.timing,source:document.querySelector('#source').value,
          fonts:[...document.fonts].filter(f=>/Math/.test(f.family)).map(f=>[f.family,f.style,f.weight,f.status]),
          library:document.querySelector('.fw-info p').textContent,
        })));
        throw Error('A timing signal or input was lost');
      }
      const data=await page.evaluate(()=>({
        ...window.timing,origin:performance.timeOrigin,source:document.querySelector('#source').value,
        focused:document.activeElement.id==='editor',
        damaged:/Не удалось прочитать/.test(document.querySelector('.fw-info p').textContent),
        count:document.querySelector('.fw-count').textContent,
      }));
      assert.equal(data.source,'x+1');
      assert.ok(data.focus && data.focused);
      assert.equal(data.damaged,profile==='damaged');
      assert.equal(data.count,profile==='large'?'Мои формулы · 200':'');
      assert.deepEqual(faults,[]);
      attempt.loaded=data.fontAtKey==='loaded';
      const activation=await page.evaluate(async () => {
        const nav=document.querySelector('[aria-controls="library"]');
        const items=document.querySelectorAll('.fw-item').length;
        const dormant=document.querySelectorAll('.fw-item .fw-preview').length;
        const start=performance.now();
        nav.click();
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const result={items,dormant,shown:document.querySelectorAll('.fw-item .fw-preview').length,
          firstOpen:performance.now()-start};
        document.querySelector('[aria-controls="editorPanel"]').click();
        return result;
      });
      assert.equal(activation.items,profile==='large'?12:0);
      assert.equal(activation.shown,activation.items);
      assert.equal(activation.dormant,activation.items);
      attempt.ms={firstOpen:activation.firstOpen,focus:data.ready,key:data.key,queue:data.queue,visible:data.visible,
        afterKey:data.visible-data.key,library:data.library,fontStart:data.fontStart ?? (request-data.origin)};
      assert.ok(Object.values(attempt.ms).every(Number.isFinite), JSON.stringify(attempt));
      console.log('Launch attempt',JSON.stringify(attempt));
    }
  } finally { await ctx.close(); }
}

const browser=await chromium.launch({headless:true});
try {
  console.log('Launch environment',JSON.stringify(environment()),browser.version());
  for(const [build,root] of Object.entries(roots)) {
    const css=await readFile(join(root,'mathlive-fonts.css'),'utf8');
    assert.match(css,/KaTeX_Math-Italic\.woff2/);
    console.log('Launch font declaration',build,css.match(/@font-face\s*\{[^}]*KaTeX_Math-Italic\.woff2[^}]*\}/)?.[0]);
  }
  for(let i=0;i<rounds;i++) {
    for(const [idx,profile] of Object.keys(profiles).entries()) {
      for(const build of (i+idx)%2?['before','after']:['after','before'])
        await pairMember(browser,build,profile,i+1);
    }
  }
} finally { await browser.close(); }
for(const profile of Object.keys(profiles)) for(const state of ['fresh','reload']) {
  const group=attempts.filter(t=>t.profile===profile && t.state===state);
  const row={profile,state,pairs:rounds};
  for(const build of ['before','after']) {
    const data=group.filter(t=>t.build===build);
    assert.equal(data.length,rounds);
    row[build]={fontReady:data.filter(t=>t.loaded).length,
      ...Object.fromEntries(Object.keys(data[0].ms).map(key=>[key,stats(data.map(t=>t.ms[key]))]))};
  }
  console.log('Launch result',JSON.stringify(row));
}
console.log('Launch verified',attempts.length,'key sequences, no lost input or focus');
