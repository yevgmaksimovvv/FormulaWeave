import assert from 'node:assert/strict';

// Browser time through the frame after a new digit intersects the viewport.
async function measure({page,fill,press,id}) {
  const latency=[];
  for(const input of ['x+x','x'+'+\\frac{\\sqrt{x}}{2}'.repeat(10)]) {
    const ms=[];
    await fill(input);
    await id('editor').scrollIntoViewIfNeeded();
    for(const digit of '78787') {
      await press('Control+Home','Shift+ArrowRight');
      await page.evaluate(digit=>{
        window.elapsed=null;
        document.querySelector('#source').addEventListener('keydown',event=>{
          if(!event.isTrusted || event.key!==digit) return;
          const root=document.querySelector('#editor').shadowRoot;
          const seen=new IntersectionObserver(entries=>{
            if(!entries.some(e=>e.intersectionRatio>0)) return;
            seen.disconnect();
            requestAnimationFrame(()=>{window.elapsed=performance.now()-event.timeStamp;});
          });
          requestAnimationFrame(function check() {
            const glyph=[...root.querySelectorAll('.ML__base *')].find(
              n=>!n.children.length && n.textContent===digit && n.checkVisibility({visibilityProperty:true}));
            if(glyph) seen.observe(glyph);
            else requestAnimationFrame(check);
          });
        },{once:true,capture:true});
      },digit);
      await press(digit);
      await page.waitForFunction(()=>window.elapsed>0);
      ms.push(await page.evaluate(()=>window.elapsed));
    }
    latency.push({chars:input.length,ms,medianMs:[...ms].sort((a,b)=>a-b)[2]});
  }
  return latency;
}

export async function latexAssist(browser,browserPage) {
  const ui=await browserPage(browser,1440,900,1,false,null,'latex-assist');
  const {page,press,source,id,click,focused,fill,finish}=ui;
  const hints=page.locator('#latexHints[role=listbox]');
  const active=hints.locator('[role=option][aria-selected=true]');
  const marks=page.locator('#latexPair mark');
  const actions={};
  async function check(text,caret=text.length) {
    assert.equal(await focused(),'source');
    assert.equal(await source(),text);
    assert.deepEqual(await id('source').evaluate(s=>[s.selectionStart,s.selectionEnd]),[caret,caret]);
  }
  async function type(name,...keys) {
    await press(...keys);
    actions[name]=(actions[name]||0)+keys.length;
  }
  await press('Alt+2',...'\\s');
  const first=await active.innerText();
  await press('ArrowDown');
  assert.notEqual(await active.innerText(),first);
  await press('ArrowUp');
  assert.equal(await active.innerText(),first);
  await press('Escape');
  await check('\\s');
  assert.ok(!await hints.isVisible());
  await press('Tab');
  assert.notEqual(await focused(),'source');
  await press('Alt+2','Control+a',...'\\fr','Alt+5');
  assert.equal(await focused(),'paletteQuery');
  assert.ok(!await hints.isVisible());
  await press('Escape');
  assert.equal(await source(),'\\fr');

  await fill('');
  await id('format').selectOption('latex');
  await press('Alt+2');
  await type('fraction',...'\\fr','Enter');
  await check('\\frac{}{}',6);
  await type('fraction',...'\\fr','Enter','x','Tab','y','Tab','z','Tab');
  await check('\\frac{\\frac{x}{y}}{z}');
  assert.ok(await id('copy').isEnabled());
  await press('Tab');
  assert.notEqual(await focused(),'source');
  await press('Alt+2','Control+a',...'\\fr','Enter','x','Tab','y','Tab','+',...'\\fr','Enter','a','Tab','b','Tab');
  await check('\\frac{x}{y}+\\frac{a}{b}');
  await press('Tab');
  assert.notEqual(await focused(),'source');
  await press('Alt+2','Control+a');
  await type('integral',...'\\int','Enter','0','Tab','1','Tab','x','d','x');
  await check('\\int_{0}^{1}xdx');
  assert.ok(await id('copy').isEnabled());
  await press('Control+a',...'\\fr');
  await active.click();
  await press('x','Tab','y','Shift+Tab');
  await check('\\frac{x}{y}',7);
  await fill('(x)');
  // The preceding fraction can still have visible marks when fill returns.
  await page.waitForFunction(()=>[...document.querySelectorAll('#latexPair mark')]
    .map(node=>node.textContent).join('')==='()');
  assert.deepEqual(await marks.allTextContents(),['(',')']);
  const latency=await measure(ui);

  await fill('');
  await id('format').selectOption('ascii');
  await press('Alt+2',...'\\fr');
  await check('\\fr');
  assert.ok(!await hints.isVisible());
  await fill('');
  await id('format').selectOption('latex');
  await press('Alt+2','\\');
  // Same physical keys as "fr" on a Russian keyboard.
  const cdp=await page.context().newCDPSession(page);
  for(const [code,key] of [['KeyF','а'],['KeyR','к']]) {
    await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key,code,text:key});
    await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key,code});
  }
  await check('\\ак');
  assert.ok(!await hints.isVisible());

  await press('Control+a',...'\\fr');
  await active.waitFor();
  await cdp.send('Input.imeSetComposition',{text:'а',selectionStart:1,selectionEnd:1});
  assert.ok(!await hints.isVisible());
  await cdp.send('Input.insertText',{text:'а'});
  assert.equal(await source(),'\\frа');
  assert.ok(!await hints.isVisible());

  const snippets='sq = \\sqrt{}\nff = \\frac{}{}';
  await click('shortcuts');
  assert.ok(await id('latexEnabled').isChecked());
  await id('latexSnippets').fill(snippets);
  await click('latexSave');
  assert.ok(await page.evaluate(()=>localStorage.getItem('formulaweave.latex-assist')));
  await page.reload();
  await page.waitForSelector('#editor');
  await press('Alt+2','Control+a',...'\\sq');
  await check('\\sq');
  await press('Enter');
  await check('\\sqrt{}',6);
  await press('Control+z');
  await check('\\sq');
  await click('shortcuts');
  await id('latexEnabled').uncheck();
  await click('latexSave');
  await page.reload();
  await page.waitForSelector('#editor');
  await press('Alt+2','Control+a',...'\\fr');
  await check('\\fr');
  assert.ok(!await hints.isVisible());
  await press('Control+a',...'\\sq');
  await check('\\sq');
  assert.ok(!await hints.isVisible());
  await fill('(x)');
  assert.ok(!await marks.first().isVisible());
  await click('shortcuts');
  assert.ok(!await id('latexEnabled').isChecked());
  await id('latexEnabled').check();
  await click('latexSave');
  await press('Alt+2','Control+a',...'\\ff','Enter');
  await check('\\frac{}{}',6);
  await finish();
  console.log('LaTeX',JSON.stringify({actions,latency}));
  return {actions,latency};
}
